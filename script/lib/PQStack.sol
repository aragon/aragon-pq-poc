// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Vm} from "forge-std/Vm.sol";
import {IEntryPoint} from "account-abstraction/interfaces/IEntryPoint.sol";
import {IPQAccountFactory} from "../../src/interfaces/IPQAccount.sol";
import {LeanSphincsImmutableAccountFactory} from "../../src/pq-account/LeanSphincsImmutableAccountFactory.sol";

/// @notice Deploys the PQ signature verifier, from the artifact of EthLabs' own Foundry project, and
///         the factory of our immutable copy of their account.
///
/// They go through the deterministic CREATE2 deployer with a zero salt, so each address commits to
/// the exact bytecode. The check script recomputes the addresses from a local build, which proves
/// that the onchain contracts match this repo's source without trusting the deployment record.
library PQStack {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    address internal constant CREATE2_DEPLOYER = 0x4e59b44847b379578588920cA78FbF26c0B4956C;
    string private constant VERIFIER = "lib/PQAI-Accounts/out/LeanSphincsVerifier.sol/LeanSphincsProofVerifier.json";

    struct Stack {
        address leanSphincsVerifier;
        address accountFactory;
    }

    function predict(address entryPoint) internal view returns (Stack memory stack) {
        (stack,,) = _plan(entryPoint);
    }

    /// Deploys whatever isn't there yet. Call inside a broadcast.
    function deploy(address entryPoint) internal returns (Stack memory stack) {
        bytes memory verifierCode;
        bytes memory factoryCode;
        (stack, verifierCode, factoryCode) = _plan(entryPoint);
        _deploy(stack.leanSphincsVerifier, verifierCode);
        _deploy(stack.accountFactory, factoryCode);
    }

    /// The address commits to the key and the code, and the account can't change either.
    function accountAddress(address accountFactory, bytes32 publicKey) internal view returns (address) {
        return IPQAccountFactory(accountFactory).getAddress(publicKey, 0);
    }

    function _plan(address entryPoint)
        private
        view
        returns (Stack memory stack, bytes memory verifierCode, bytes memory factoryCode)
    {
        require(vm.isFile(VERIFIER), string.concat("missing ", VERIFIER, ": run `make build-pq`"));
        verifierCode = vm.parseJsonBytes(vm.readFile(VERIFIER), ".bytecode.object");
        stack.leanSphincsVerifier = _address(verifierCode);
        factoryCode = abi.encodePacked(
            type(LeanSphincsImmutableAccountFactory).creationCode,
            abi.encode(IEntryPoint(entryPoint), stack.leanSphincsVerifier)
        );
        stack.accountFactory = _address(factoryCode);
    }

    function _address(bytes memory initCode) private pure returns (address) {
        return vm.computeCreate2Address(bytes32(0), keccak256(initCode), CREATE2_DEPLOYER);
    }

    function _deploy(address expected, bytes memory initCode) private {
        if (expected.code.length > 0) return;
        (bool ok,) = CREATE2_DEPLOYER.call(abi.encodePacked(bytes32(0), initCode));
        require(ok && expected.code.length > 0, "CREATE2 deployment failed");
    }
}
