// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import "./ForkBase.sol";

/// @notice What the setup lets people do, and what it doesn't.
contract GovernanceTest is ForkBase {
    // ------------------------------------------------------------ the intended path

    function testExecutesAfterBothBodiesApprove() public {
        uint256 id = _propose(_setAction(42));
        _approveConventional(id, 2);
        assertFalse(spp.canExecute(id));
        _approvePq(id, 2);
        assertTrue(spp.canExecute(id));

        vm.prank(makeAddr("anyone"));
        spp.execute(id);
        assertEq(target.value(), 42);
        assertEq(target.lastCaller(), address(dao));
        _assertCheckPasses();
    }

    function testOrderOfBodiesDoesNotMatter() public {
        uint256 id = _propose(_setAction(42));
        _approvePq(id, 2);
        _approveConventional(id, 2);
        spp.execute(id);
        assertEq(target.value(), 42);
    }

    function testPqMemberCanPropose() public {
        bytes memory create = abi.encodeCall(
            IStagedProposalProcessor.createProposal, ("ipfs://metadata", _setAction(1), 0, 0, new bytes[][](0))
        );
        assertTrue(_runPq(2, address(spp), create));
    }

    /// Both multisigs change together, in one proposal that both of them approve.
    function testReplacesAMemberInBothBodies() public {
        bytes32 daveKey = _publicKey(_seed("dave"));
        Member memory carol = record.members[2];
        Member memory dave =
            Member("dave", _eoa("dave"), PQStack.accountAddress(record.pqAccountFactory, daveKey), daveKey);

        Action[] memory a = new Action[](4);
        a[0] = Action(address(conventional), 0, abi.encodeCall(IMultisig.addAddresses, (_one(dave.eoa))));
        a[1] = Action(address(conventional), 0, abi.encodeCall(IMultisig.removeAddresses, (_one(carol.eoa))));
        a[2] = Action(address(pq), 0, abi.encodeCall(IMultisig.addAddresses, (_one(dave.pqAccount))));
        a[3] = Action(address(pq), 0, abi.encodeCall(IMultisig.removeAddresses, (_one(carol.pqAccount))));
        uint256 id = _propose(a);
        _approveConventional(id, 2);
        _approvePq(id, 2);
        spp.execute(id);

        _assertFinding("conventional multisig: carol isn't a member");
        record.members[2] = dave;
        _assertCheckPasses();

        _nextBlock();
        id = _propose(_setAction(7));
        _approveConventional(id, 1);
        uint256 conventionalId = spp.getBodyProposalId(id, 0, address(conventional));
        vm.prank(dave.eoa);
        conventional.approve(conventionalId, false);
        _approvePq(id, 1);
        uint256 pqId = spp.getBodyProposalId(id, 0, address(pq));
        assertTrue(_runPq(2, address(pq), abi.encodeCall(IMultisig.approve, (pqId, false))));
        spp.execute(id);
        assertEq(target.value(), 7);
    }

    function _one(address a) private pure returns (address[] memory list) {
        list = new address[](1);
        list[0] = a;
    }

    // ------------------------------------------------------------ one body alone

    function testConventionalBodyAloneCannotExecute() public {
        uint256 id = _propose(_setAction(42));
        _approveConventional(id, 3);
        _assertCannotExecute(id, conventional);
    }

    function testPqBodyAloneCannotExecute() public {
        uint256 id = _propose(_setAction(42));
        _approvePq(id, 3);
        _assertCannotExecute(id, pq);
    }

    function _assertCannotExecute(uint256 id, IMultisig body) private {
        vm.expectRevert(abi.encodeWithSelector(IStagedProposalProcessor.ProposalExecutionForbidden.selector, id));
        spp.execute(id);

        // Executing the body's own proposal only reports its approval to SPP. It doesn't count twice.
        body.execute(spp.getBodyProposalId(id, 0, address(body)));
        vm.expectRevert(abi.encodeWithSelector(IStagedProposalProcessor.ProposalExecutionForbidden.selector, id));
        spp.execute(id);

        _assertCannotExecuteOnDao(address(body));
        assertEq(target.value(), 0);
    }

    function testOneApprovalShortIsNotEnough() public {
        uint256 id = _propose(_setAction(42));
        _approveConventional(id, 2);
        _approvePq(id, 1);
        vm.expectRevert(abi.encodeWithSelector(IStagedProposalProcessor.ProposalExecutionForbidden.selector, id));
        spp.execute(id);
    }

    function testNobodyElseCanExecuteOnDao() public {
        _assertCannotExecuteOnDao(address(this)); // sent the deployment
        _assertCannotExecuteOnDao(address(deployment));
        _assertCannotExecuteOnDao(network.pluginSetupProcessor);
        _assertCannotExecuteOnDao(record.members[0].eoa);
        _assertCannotExecuteOnDao(record.members[0].pqAccount);
    }

    function _assertCannotExecuteOnDao(address who) private {
        vm.expectRevert(abi.encodeWithSelector(IDAO.Unauthorized.selector, address(dao), who, Permissions.EXECUTE));
        vm.prank(who);
        dao.execute(bytes32(0), _setAction(13), 0);
    }

    function testExpiresAfterMaxAdvance() public {
        uint256 id = _propose(_setAction(42));
        _approveConventional(id, 2);
        _approvePq(id, 2);
        vm.warp(block.timestamp + record.maxAdvance + 1);
        vm.expectRevert(abi.encodeWithSelector(IStagedProposalProcessor.ProposalExecutionForbidden.selector, id));
        spp.execute(id);
    }

    // ------------------------------------------------------------ proposal creation

    function testMembersCannotProposeInTheMultisigs() public {
        IMultisig[2] memory bodies = [conventional, pq];
        for (uint256 i = 0; i < 2; ++i) {
            address member = i == 0 ? record.members[0].eoa : record.members[0].pqAccount;
            _expectUnauthorized(address(bodies[i]), member, Permissions.CREATE_PROPOSAL);
            vm.prank(member);
            bodies[i].createProposal("", _setAction(1), 0, uint64(block.timestamp + 1 days), "");
        }
    }

    function testOutsidersCannotPropose() public {
        address outsider = makeAddr("outsider");
        _expectUnauthorized(address(spp), outsider, Permissions.CREATE_PROPOSAL);
        vm.prank(outsider);
        spp.createProposal("", _setAction(1), 0, 0, new bytes[][](0));
    }

    /// A proposer controls the parameters SPP passes to the multisigs. They can't buy approvals.
    function testProposerCannotPreApprove() public {
        bytes[][] memory bodyParams = new bytes[][](1);
        bodyParams[0] = new bytes[](2);
        bodyParams[0][0] = abi.encode(uint256(0), true, false); // (allowFailureMap, approveProposal, tryExecution)
        bodyParams[0][1] = bodyParams[0][0];
        vm.expectPartialRevert(IStagedProposalProcessor.SubProposalCreationFailed.selector);
        vm.prank(record.members[0].eoa);
        spp.createProposal("", _setAction(1), 0, 0, bodyParams);
    }

    function testProposalsCannotBeEditedOrCanceled() public {
        uint256 id = _propose(_setAction(42));
        _approveConventional(id, 2);
        _approvePq(id, 2);
        bytes32 editId = keccak256("EDIT_PERMISSION");
        bytes32 cancelId = keccak256("CANCEL_PERMISSION");

        // Nobody has the permissions, not even the DAO.
        address[2] memory callers = [record.members[0].eoa, address(dao)];
        for (uint256 i = 0; i < 2; ++i) {
            _expectUnauthorized(address(spp), callers[i], editId);
            vm.prank(callers[i]);
            spp.edit(id, "", _setAction(666));
            _expectUnauthorized(address(spp), callers[i], cancelId);
            vm.prank(callers[i]);
            spp.cancel(id);
        }

        // Even if they were granted, the stage refuses.
        vm.startPrank(address(dao));
        dao.grant(address(spp), address(dao), editId);
        dao.grant(address(spp), address(dao), cancelId);
        vm.expectRevert(abi.encodeWithSelector(IStagedProposalProcessor.ProposalCanNotBeEdited.selector, id, 0));
        spp.edit(id, "", _setAction(666));
        vm.expectRevert(abi.encodeWithSelector(IStagedProposalProcessor.ProposalCanNotBeCancelled.selector, id, 0));
        spp.cancel(id);
        vm.stopPrank();
    }

    function _expectUnauthorized(address where, address who, bytes32 permissionId) private {
        vm.expectRevert(abi.encodeWithSelector(IDAO.DaoUnauthorized.selector, address(dao), where, who, permissionId));
    }

    // ------------------------------------------------------------ what a PQ approval covers

    /// The proposal IDs commit to the content, so a signer can recompute instead of trusting an RPC.
    function testProposalIdsCanBeRecomputed() public {
        Action[] memory actions = _setAction(42);
        uint256 id = _propose(actions);
        bytes32 salt = keccak256(abi.encode(actions, bytes("ipfs://metadata"), record.members[0].eoa));
        assertEq(id, uint256(keccak256(abi.encode(block.chainid, block.number, address(spp), salt))));

        Action[] memory bodyActions = _actions(
            address(spp),
            abi.encodeCall(
                IStagedProposalProcessor.reportProposalResult,
                (id, 0, IStagedProposalProcessor.ResultType.Approval, false)
            )
        );
        salt = keccak256(abi.encode(bodyActions, abi.encode(address(spp), id, uint16(0))));
        assertEq(
            spp.getBodyProposalId(id, 0, address(pq)),
            uint256(keccak256(abi.encode(block.chainid, block.number, address(pq), salt)))
        );
    }

    // ------------------------------------------------------------ PQ accounts

    /// The first approval deploys the account. It never needs ETH: whoever submits pays.
    function testPqApprovalNeedsNoEth() public {
        Member memory alice = record.members[0];
        uint256 id = _propose(_setAction(42));
        assertEq(alice.pqAccount.code.length, 0);
        _approvePq(id, 1);
        assertGt(alice.pqAccount.code.length, 0);
        assertEq(alice.pqAccount.balance, 0);
        assertTrue(pq.hasApproved(spp.getBodyProposalId(id, 0, address(pq)), alice.pqAccount));
    }

    function testWrongPqKeyIsRejected() public {
        uint256 id = spp.getBodyProposalId(_propose(_setAction(42)), 0, address(pq));
        PackedUserOperation memory op = _userOp(0, address(pq), abi.encodeCall(IMultisig.approve, (id, false)));
        op.signature = _pqSignature(_seed("mallory"), entryPoint.getUserOpHash(op));
        _expectSignatureError(op);
    }

    function testPqSignatureCannotBeReusedForAnotherCall() public {
        uint256 id = spp.getBodyProposalId(_propose(_setAction(42)), 0, address(pq));
        PackedUserOperation memory op = _userOp(0, address(pq), abi.encodeCall(IMultisig.approve, (id, false)));
        op.signature = _pqSignature(_seed("alice"), entryPoint.getUserOpHash(op));
        op.callData =
            abi.encodeCall(IPQAccount.execute, (address(pq), 0, abi.encodeCall(IMultisig.approve, (id, true))));
        _expectSignatureError(op);
    }

    function _expectSignatureError(PackedUserOperation memory op) private {
        PackedUserOperation[] memory ops = new PackedUserOperation[](1);
        ops[0] = op;
        vm.expectRevert(abi.encodeWithSelector(IEntryPoint.FailedOp.selector, 0, "AA24 signature error"));
        vm.prank(submitter, submitter);
        entryPoint.handleOps(ops, payable(submitter));
    }

    // ------------------------------------------------------------ bad deployments

    function testRefusesAThresholdThatNeedsEveryMember() public {
        Config memory c = _config();
        c.pqMinApprovals = 3;
        GovernanceDeployment.Params memory p = Deployer.params(c, record.pqAccountFactory);
        GovernanceDeployment.Aragon memory a = Deployer.aragon(network);
        vm.expectRevert(abi.encodeWithSelector(GovernanceDeployment.ThresholdNotBelowMemberCount.selector, 3, 3));
        new GovernanceDeployment(a, p);
    }
}
