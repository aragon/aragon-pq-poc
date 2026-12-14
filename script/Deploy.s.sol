// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {GovernanceDeployment} from "../src/GovernanceDeployment.sol";
import {Deployer} from "./lib/Deployer.sol";
import {PQStack} from "./lib/PQStack.sol";
import {Config, Network, Records} from "./lib/Records.sol";

/// @notice Broadcasts the deployment. Use scripts/deploy.sh, which also writes the record and checks it.
contract Deploy is Script {
    function run(string calldata configPath) external {
        Network memory n = Records.loadNetwork();
        Config memory c = Records.loadConfig(configPath);
        vm.startBroadcast();
        (GovernanceDeployment deployment, PQStack.Stack memory stack) = Deployer.deploy(n, c);
        vm.stopBroadcast();
        console.log("GovernanceDeployment", address(deployment));
        console.log("PQ account factory  ", stack.accountFactory);
    }
}

/// @notice Writes the deployment record from what is actually onchain.
contract WriteRecord is Script {
    function run(string calldata configPath, address deployment, uint256 deployBlock, string calldata recordPath)
        external
    {
        Network memory n = Records.loadNetwork();
        Records.save(
            Records.build(
                GovernanceDeployment(deployment),
                deployBlock,
                PQStack.predict(n.entryPoint).accountFactory,
                Records.loadConfig(configPath)
            ),
            recordPath
        );
        console.log("Wrote", recordPath);
    }
}
