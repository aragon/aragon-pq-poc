// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import "./ForkBase.sol";

/// @dev A valid UUPS upgrade target that does nothing else. An account upgraded to it is dead.
contract Brick {
    function proxiableUUID() external pure returns (bytes32) {
        return 0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc;
    }
}

interface IUpstreamAccount {
    function upgradeToAndCall(address implementation, bytes calldata data) external;
    function rotateOwnerKey(bytes32 publicKey) external;
    function setRecoveryKey(address recoveryKey) external;
    function initialize(bytes32 publicKey) external;
    function owner() external view returns (bytes32);
}

/// @notice The setup must keep working when leanSPHINCS is broken, i.e. when an attacker can sign for
///         every PQ member. The tests model that by letting the attacker use the members' seeds.
contract ForgedSignaturesTest is ForkBase {
    bytes32 private constant IMPLEMENTATION_SLOT = 0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc;

    /// The attacker gets to act first, from every account, with everything that would lock a member
    /// out of EthLabs' accounts. The DAO must still be able to act afterwards.
    function testForgerCannotFreezeTheDao() public {
        address brick = address(new Brick());
        bytes[4] memory attacks = [
            abi.encodeCall(IUpstreamAccount.upgradeToAndCall, (brick, "")),
            abi.encodeCall(IUpstreamAccount.rotateOwnerKey, (keccak256("attacker"))),
            abi.encodeCall(IUpstreamAccount.setRecoveryKey, (makeAddr("attacker"))),
            abi.encodeCall(IUpstreamAccount.initialize, (keccak256("attacker")))
        ];
        address implementation = IPQAccountFactory(record.pqAccountFactory).accountImplementation();
        for (uint256 i = 0; i < record.members.length; ++i) {
            Member memory m = record.members[i];
            for (uint256 j = 0; j < attacks.length; ++j) {
                assertFalse(_runPq(i, m.pqAccount, attacks[j]), "the attack worked");
            }
            assertEq(IPQAccount(m.pqAccount).owner(), m.pqPublicKey);
            assertEq(address(uint160(uint256(vm.load(m.pqAccount, IMPLEMENTATION_SLOT)))), implementation);
        }

        uint256 id = _propose(_setAction(42));
        _approveConventional(id, 2);
        _approvePq(id, 2);
        spp.execute(id);
        assertEq(target.value(), 42);
    }

    /// Control for the test above: the same calls do lock members out of the upstream account.
    function testUpstreamAccountCanBeBricked() public {
        address factory = _create(
            abi.encodePacked(
                _upstream("LeanSphincsSimpleAccountFactory"),
                abi.encode(network.entryPoint, PQStack.predict(network.entryPoint).leanSphincsVerifier)
            )
        );
        vm.prank(entryPoint.senderCreator());
        address account = IPQAccountFactory(factory).createAccount(record.members[0].pqPublicKey, 0);

        vm.startPrank(account); // as execute(account, 0, ...) would
        IUpstreamAccount(account).rotateOwnerKey(keccak256("attacker"));
        assertEq(IUpstreamAccount(account).owner(), keccak256("attacker"));
        IUpstreamAccount(account).upgradeToAndCall(address(new Brick()), "");
        vm.stopPrank();
        vm.expectRevert();
        IUpstreamAccount(account).owner();
    }

    /// Without DELEGATECALL, CALLCODE and SELFDESTRUCT, only the account's own code can change it.
    function testAccountCodeCannotRunForeignCode() public view {
        bytes memory code = IPQAccountFactory(record.pqAccountFactory).accountImplementation().code;
        assertGt(code.length, 0);
        for (uint256 i = 0; i < code.length; ++i) {
            uint8 op = uint8(code[i]);
            assertTrue(op != 0xf4 && op != 0xf2 && op != 0xff, "forbidden opcode");
            if (op >= 0x60 && op <= 0x7f) i += op - 0x5f; // skip PUSH data
        }
    }

    /// An attacker can use up a nonce before the member does, but ERC-4337 has 2^192 nonce sequences
    /// per account. The member signs with an unused one.
    function testForgerCannotExhaustNonces() public {
        uint256 pqId = spp.getBodyProposalId(_propose(_setAction(42)), 0, address(pq));
        bytes memory approve = abi.encodeCall(IMultisig.approve, (pqId, false));
        PackedUserOperation memory op = _userOp(0, address(pq), approve);
        op.signature = _pqSignature(_seed("alice"), entryPoint.getUserOpHash(op));

        // Front-run: the attacker deploys the account and takes the nonce.
        assertTrue(_runPq(0, address(target), abi.encodeCall(Target.set, (666))));
        PackedUserOperation[] memory ops = new PackedUserOperation[](1);
        ops[0] = op;
        vm.expectPartialRevert(IEntryPoint.FailedOp.selector);
        vm.prank(submitter, submitter);
        entryPoint.handleOps(ops, payable(submitter));

        op = _userOp(0, address(pq), approve);
        op.nonce = entryPoint.getNonce(op.sender, uint192(uint256(keccak256("random"))));
        op.signature = _pqSignature(_seed("alice"), entryPoint.getUserOpHash(op));
        assertTrue(_submit(op));
        assertTrue(pq.hasApproved(pqId, op.sender));
    }

    /// A forged approval does nothing a member's wouldn't: it counts, and can't be used as a "no".
    function testForgedApprovalsOnlyHelpTheProposal() public {
        uint256 id = _propose(_setAction(42));
        _approvePq(id, 3); // the attacker
        assertFalse(spp.canExecute(id));
        _approveConventional(id, 2);
        assertTrue(spp.canExecute(id));
    }

    function _upstream(string memory name) private view returns (bytes memory) {
        string memory path = string.concat("lib/PQAI-Accounts/out/", name, ".sol/", name, ".json");
        return vm.parseJsonBytes(vm.readFile(path), ".bytecode.object");
    }

    function _create(bytes memory code) private returns (address a) {
        assembly {
            a := create(0, add(code, 0x20), mload(code))
        }
        require(a != address(0), "create failed");
    }
}
