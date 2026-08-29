// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {ParimutuelMarket} from "../src/ParimutuelMarket.sol";

contract ParimutuelMarketTest is Test {
    ParimutuelMarket market;

    address oracle = makeAddr("oracle");
    address alice = makeAddr("alice"); // YES (White)
    address bob = makeAddr("bob"); //     NO (Black)

    uint256 marketId = 1760000001;
    uint64 closeAt = 600; // seconds after deploy-time warp base

    function setUp() public {
        market = new ParimutuelMarket(oracle);
        market.createMarket(marketId, uint64(block.timestamp + closeAt));
    }

    function _bet(address who, uint8 outcome, uint256 amount) internal {
        deal(who, amount);
        vm.prank(who);
        market.placeBet{value: amount}(marketId, outcome);
    }

    function _close() internal {
        vm.warp(block.timestamp + closeAt);
    }

    /*//////////////////////////////////////////////////////////////
                              HAPPY PATH
    //////////////////////////////////////////////////////////////*/
    function test_SettleYes_PaysProRata() public {
        _bet(alice, market.YES(), 1 ether);
        _bet(bob, market.NO(), 3 ether); // odds 4:1 against YES

        _close();
        vm.prank(oracle);
        market.resolveMarket(marketId, market.YES());

        (uint256 payoutPerUnit) = market.getPayoutPerUnit(marketId);
        assertEq(payoutPerUnit, 4); // 4 / 1
        assertEq(market.getClaimable(marketId, alice), 4 ether);
        assertEq(market.getClaimable(marketId, bob), 0);

        vm.prank(alice);
        market.claimReward(marketId);
        assertEq(alice.balance, 4 ether);
        assertEq(address(market).balance, 0);
    }

    function test_LoserEmpty_WinnerGetsStakeBack() public {
        _bet(alice, market.YES(), 1 ether);
        _close();
        vm.prank(oracle);
        market.resolveMarket(marketId, market.YES());

        assertEq(market.getClaimable(marketId, alice), 1 ether);
        vm.prank(alice);
        market.claimReward(marketId);
        assertEq(alice.balance, 1 ether);
    }

    function test_DrawCancel_RefundsBothPools() public {
        _bet(alice, market.YES(), 1 ether);
        _bet(bob, market.NO(), 3 ether);

        vm.prank(oracle);
        market.cancelMarket(marketId);

        assertEq(market.getClaimable(marketId, alice), 1 ether);
        assertEq(market.getClaimable(marketId, bob), 3 ether);

        vm.prank(alice);
        market.claimReward(marketId);
        vm.prank(bob);
        market.claimReward(marketId);
        assertEq(address(market).balance, 0);
    }

    /*//////////////////////////////////////////////////////////////
                              GUARDS
    //////////////////////////////////////////////////////////////*/
    function test_RevertIf_BetBeforeCreateOrAfterClose() public {
        _bet(alice, 1, 1 ether);
        _close();
        vm.expectRevert(ParimutuelMarket.BettingStillOpen.selector);
        _bet(bob, 2, 1 ether);
    }

    function test_RevertIf_BetInvalidOutcomeOrZero() public {
        vm.expectRevert(ParimutuelMarket.InvalidOutcome.selector);
        _bet(alice, 0, 1 ether); // outcome 0 reserved

        vm.expectRevert(ParimutuelMarket.InvalidOutcome.selector);
        _bet(alice, 7, 1 ether);

        vm.expectRevert(ParimutuelMarket.InvalidAmount.selector);
        _bet(alice, 1, 0);
    }

    function test_RevertIf_ResolveBeforeClose() public {
        vm.prank(oracle);
        vm.expectRevert(ParimutuelMarket.BettingStillOpen.selector);
        market.resolveMarket(marketId, 1);
    }

    function test_RevertIf_DoubleResolve() public {
        _bet(alice, 1, 1 ether);
        _close();
        vm.startPrank(oracle);
        market.resolveMarket(marketId, 1);
        vm.expectRevert(ParimutuelMarket.AlreadyResolved.selector);
        market.resolveMarket(marketId, 1);
        vm.stopPrank();
    }

    function test_RevertIf_DoubleClaim() public {
        _bet(alice, 1, 1 ether);
        _close();
        vm.prank(oracle);
        market.resolveMarket(marketId, 1);
        vm.startPrank(alice);
        market.claimReward(marketId);
        vm.expectRevert(ParimutuelMarket.AlreadyClaimed.selector);
        market.claimReward(marketId);
        vm.stopPrank();
    }

    function test_RevertIf_BetAfterResolve() public {
        _bet(alice, 1, 1 ether);
        _close();
        vm.prank(oracle);
        market.resolveMarket(marketId, 1);
        vm.expectRevert(ParimutuelMarket.MarketNotOpen.selector);
        _bet(bob, 2, 1 ether);
    }

    function test_RevertIf_NonOracleResolves() public {
        vm.prank(bob);
        vm.expectRevert(ParimutuelMarket.OnlyOracle.selector);
        market.resolveMarket(marketId, 1);
    }

    function test_RevertIf_WinningPoolEmpty() public {
        _bet(bob, 2, 1 ether);
        _close();
        vm.prank(oracle);
        vm.expectRevert(ParimutuelMarket.WinningPoolEmpty.selector);
        market.resolveMarket(marketId, 1); // nobody bet YES
    }

    function test_RevertIf_CreateDuplicateMarket() public {
        vm.prank(oracle);
        vm.expectRevert(ParimutuelMarket.MarketNotOpen.selector);
        market.createMarket(marketId, uint64(block.timestamp + 60));
    }

    function test_OwnerIsFallbackOracle() public {
        _bet(alice, market.YES(), 1 ether);
        _close();
        address ownerAddr = market.owner();
        vm.prank(ownerAddr);
        market.resolveMarket(marketId, market.YES());

        uint8 state;
        (state, , , , ) = market.getMarket(marketId);
        assertEq(state, 1); // 1 = Resolved
    }

    receive() external payable {}
}