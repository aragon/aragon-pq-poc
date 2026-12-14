// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {PQStack} from "./lib/PQStack.sol";
import {Records} from "./lib/Records.sol";

/// @notice Writes what the TypeScript code needs to use PQ accounts without trusting an RPC.
///         Run `make pq-config` after changing the account, the factory or compiler settings.
contract PQAccountConfig is Script {
    string public constant PATH = "config/pq-account.json";

    function run() external {
        vm.writeFile(PATH, json());
        console.log("Wrote", PATH);
    }

    function json() public view returns (string memory) {
        address entryPoint = Records.loadNetwork().entryPoint;
        address factory = PQStack.predict(entryPoint).accountFactory;
        // The factory's constructor creates the implementation, as its first contract.
        address implementation = vm.computeCreateAddress(factory, 1);
        return string.concat(
            '{\n  "entryPoint": "',
            vm.toString(entryPoint),
            '",\n  "accountFactory": "',
            vm.toString(factory),
            '",\n  "accountImplementation": "',
            vm.toString(implementation),
            '",\n  "proxyCreationCode": "',
            vm.toString(type(ERC1967Proxy).creationCode),
            '"\n}\n'
        );
    }
}
