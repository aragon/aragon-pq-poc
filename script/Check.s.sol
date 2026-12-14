// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {Vm} from "forge-std/Vm.sol";
import {Checker, LogEntry} from "./lib/Checker.sol";
import {Record, Records} from "./lib/Records.sol";

/// @notice Read-only check of a live setup against its record. Fails if any requirement is violated.
contract Check is Script {
    /// Public RPCs limit how many blocks one eth_getLogs call may span.
    uint256 private constant LOG_RANGE = 10_000;

    LogEntry[] private _logs;

    function run(string calldata recordPath) external {
        Record memory r = Records.load(recordPath);
        for (uint256 from = r.deployBlock; from <= block.number; from += LOG_RANGE) {
            uint256 to = from + LOG_RANGE - 1;
            Vm.EthGetLogs[] memory logs =
                vm.eth_getLogs(from, to < block.number ? to : block.number, r.dao, new bytes32[](0));
            for (uint256 i = 0; i < logs.length; ++i) {
                _logs.push(LogEntry(logs[i].topics, logs[i].data));
            }
        }

        string[] memory findings = new Checker().check(Records.loadNetwork(), r, _logs);
        for (uint256 i = 0; i < findings.length; ++i) {
            console.log("FAIL", findings[i]);
        }
        require(findings.length == 0, "the setup violates its security requirements");
        console.log("All security requirements hold.");
    }
}
