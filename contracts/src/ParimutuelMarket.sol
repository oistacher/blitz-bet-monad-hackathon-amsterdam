// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title ParimutuelMarket — binary YES/NO pools, settled by an automated oracle.
/// @notice Q: "Will White win?" — outcome 1 = YES (White), 2 = NO (Black).
///         Draw/aborted games are cancelled (full refund), never resolved.
///         Pull payments only; resolution is one-shot and gated on betting close.
contract ParimutuelMarket {
    /*//////////////////////////////////////////////////////////////
                              ERRORS
    //////////////////////////////////////////////////////////////*/
    error OnlyOwner();
    error OnlyOracle();
    error InvalidOutcome();
    error InvalidAmount();
    error MarketNotOpen();
    error BettingStillOpen();
    error AlreadyResolved();
    error WinningPoolEmpty();
    error AlreadyClaimed();
    error NothingToClaim();
    error Reentrant();

    /*//////////////////////////////////////////////////////////////
                              CONSTANTS
    //////////////////////////////////////////////////////////////*/
    uint8 public constant YES = 1;
    uint8 public constant NO = 2;

    /*//////////////////////////////////////////////////////////////
                              TYPES
    //////////////////////////////////////////////////////////////*/
    enum MarketState { Open, Resolved, Cancelled }

    struct Bet {
        uint256 yesStake;
        uint256 noStake;
        bool claimed;
    }

    struct Market {
        MarketState state;
        uint64 bettingEndsAt;
        uint256 yesTotal;
        uint256 noTotal;
        uint8 winningOutcome; // 0 while undecided
        mapping(address => Bet) bets;
    }

    /*//////////////////////////////////////////////////////////////
                              STORAGE
    //////////////////////////////////////////////////////////////*/
    address public owner;
    address public oracle;
    uint256 public marketCount;

    mapping(uint256 => Market) private markets;

    bool private locked;

    /*//////////////////////////////////////////////////////////////
                        EVENTS (frozen in shared/abi.json)
    //////////////////////////////////////////////////////////////*/
    event MarketCreated(uint256 indexed marketId, uint64 bettingEndsAt);
    event BetPlaced(uint256 indexed marketId, address indexed bettor, uint8 outcome, uint256 amount);
    event MarketResolved(uint256 indexed marketId, uint8 winningOutcome);
    event RewardClaimed(uint256 indexed marketId, address indexed bettor, uint256 amount);
    event MarketCancelled(uint256 indexed marketId);
    event OracleUpdated(address indexed oldOracle, address indexed newOracle);

    /*//////////////////////////////////////////////////////////////
                              MODIFIERS
    //////////////////////////////////////////////////////////////*/
    modifier onlyOwner() {
        if (msg.sender != owner) revert OnlyOwner();
        _;
    }

    /// Owner is a fallback oracle so the demo can settle markets by hand.
    modifier onlyOracle() {
        if (msg.sender != oracle && msg.sender != owner) revert OnlyOracle();
        _;
    }

    modifier noReentry() {
        if (locked) revert Reentrant();
        locked = true;
        _;
        locked = false;
    }

    constructor(address _oracle) {
        owner = msg.sender;
        oracle = _oracle;
    }

    /*//////////////////////////////////////////////////////////////
                              ADMIN
    //////////////////////////////////////////////////////////////*/
    function setOracle(address _oracle) external onlyOwner {
        address old = oracle;
        oracle = _oracle;
        emit OracleUpdated(old, _oracle);
    }

    /*//////////////////////////////////////////////////////////////
                              MARKETS
    //////////////////////////////////////////////////////////////*/
    function createMarket(uint256 marketId, uint64 bettingEndsAt) external onlyOracle {
        Market storage m = markets[marketId];
        if (bettingEndsAt <= block.timestamp) revert BettingStillOpen();
        if (m.bettingEndsAt != 0) revert MarketNotOpen(); // already created

        m.state = MarketState.Open;
        m.bettingEndsAt = bettingEndsAt;
        unchecked { ++marketCount; }
        emit MarketCreated(marketId, bettingEndsAt);
    }

    function placeBet(uint256 marketId, uint8 outcome) external payable noReentry {
        if (msg.value == 0) revert InvalidAmount();
        if (outcome != YES && outcome != NO) revert InvalidOutcome();

        Market storage m = markets[marketId];
        if (m.state != MarketState.Open) revert MarketNotOpen();
        if (block.timestamp >= m.bettingEndsAt) revert BettingStillOpen();

        if (outcome == YES) {
            m.yesTotal += msg.value;
            m.bets[msg.sender].yesStake += msg.value;
        } else {
            m.noTotal += msg.value;
            m.bets[msg.sender].noStake += msg.value;
        }
        emit BetPlaced(marketId, msg.sender, outcome, msg.value);
    }

    function resolveMarket(uint256 marketId, uint8 winningOutcome) external onlyOracle noReentry {
        Market storage m = markets[marketId];
        if (m.state != MarketState.Open) revert AlreadyResolved();
        if (block.timestamp < m.bettingEndsAt) revert BettingStillOpen();
        if (winningOutcome != YES && winningOutcome != NO) revert InvalidOutcome();

        uint256 winningPool = winningOutcome == YES ? m.yesTotal : m.noTotal;
        if (winningPool == 0) revert WinningPoolEmpty(); // oracle must cancel instead

        m.state = MarketState.Resolved;
        m.winningOutcome = winningOutcome;
        emit MarketResolved(marketId, winningOutcome);
    }

    /// @notice Draw / aborted game: refund both pools. Never sets a winner.
    function cancelMarket(uint256 marketId) external onlyOracle {
        Market storage m = markets[marketId];
        if (m.state != MarketState.Open) revert AlreadyResolved();
        m.state = MarketState.Cancelled;
        emit MarketCancelled(marketId);
    }

    /*//////////////////////////////////////////////////////////////
                          SETTLEMENT (pull payments)
    //////////////////////////////////////////////////////////////*/
    /// @dev payout = winningStake * totalPool / winningPool (divisor rounding dust stays in contract).
    function getClaimable(uint256 marketId, address bettor) public view returns (uint256) {
        Market storage m = markets[marketId];
        Bet storage b = m.bets[bettor];
        if (b.claimed) return 0;

        if (m.state == MarketState.Cancelled) {
            return b.yesStake + b.noStake;
        }
        if (m.state != MarketState.Resolved) {
            return 0;
        }

        if (m.winningOutcome == YES) {
            uint256 stake = b.yesStake;
            if (stake == 0) return 0;
            uint256 totalPool = m.yesTotal + m.noTotal;
            return (stake * totalPool) / m.yesTotal; // losing pool empty => stake back
        }
        uint256 stake2 = b.noStake;
        if (stake2 == 0) return 0;
        uint256 totalPool2 = m.yesTotal + m.noTotal;
        return (stake2 * totalPool2) / m.noTotal;
    }

    function claimReward(uint256 marketId) external noReentry {
        Market storage m = markets[marketId];
        Bet storage b = m.bets[msg.sender];
        if (b.claimed) revert AlreadyClaimed();

        uint256 amount = getClaimable(marketId, msg.sender);
        if (amount == 0) revert NothingToClaim();

        b.claimed = true;
        (bool ok, ) = msg.sender.call{value: amount}("");
        require(ok, "transfer failed");
        emit RewardClaimed(marketId, msg.sender, amount);
    }

    /*//////////////////////////////////////////////////////////////
                              VIEWS
    //////////////////////////////////////////////////////////////*/
    /// @return state 0=Open 1=Resolved 2=Cancelled
    function getMarket(uint256 marketId)
        external
        view
        returns (uint8 state, uint256 yesTotal, uint256 noTotal, uint8 winningOutcome, uint64 bettingEndsAt)
    {
        Market storage m = markets[marketId];
        return (uint8(m.state), m.yesTotal, m.noTotal, m.winningOutcome, m.bettingEndsAt);
    }

    /// @notice wei paid per 1 wei staked on the winning side (0 while open).
    function getPayoutPerUnit(uint256 marketId) external view returns (uint256) {
        Market storage m = markets[marketId];
        if (m.state != MarketState.Resolved) return 0;
        uint256 totalPool = m.yesTotal + m.noTotal;
        return m.winningOutcome == YES ? totalPool / m.yesTotal : totalPool / m.noTotal;
    }
}