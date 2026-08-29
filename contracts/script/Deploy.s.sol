// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";
import {ParimutuelMarket} from "../src/ParimutuelMarket.sol";

/// @notice Network-agnostic deploy. Reads from .env:
///         MONAD_RPC_URL, PRIVATE_KEY (required); ORACLE_ADDRESS (optional, defaults to deployer).
///         The RPC URL decides the network (testnet 10143 or mainnet 143) — nothing else to change.
contract Deploy is Script {
    function run() public {
        uint256 deployerKey = vm.envUint("PRIVATE_KEY");
        address deployer = vm.addr(deployerKey);

        address oracleAddr = vm.envOr("ORACLE_ADDRESS", deployer);

        vm.startBroadcast(deployerKey);
        ParimutuelMarket market = new ParimutuelMarket(oracleAddr);
        vm.stopBroadcast();

        console2.log("Deployer:    ", deployer);
        console2.log("Oracle:      ", oracleAddr);
        console2.log("Market at:   ", address(market));
        console2.log("chainId:     ", block.chainid);
        console2.log("Now write this address into shared/deployment.json and the frontend/backend .env files.");
    }
}