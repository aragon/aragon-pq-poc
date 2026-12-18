// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import "./ForkBase.sol";

/// @notice The double multisig deployed with a slow path: a second SPP that needs the conventional
///         multisig only, then a delay in which any conventional member can cancel.
///
/// With both schemes intact, members use the fast path and nothing waits. The slow path is the fallback
/// for a PQ side that no longer works. Its price: forged ECDSA approvals execute unless a member cancels
/// in time.
contract SlowPathTest is ForkBase {
    uint64 private constant DELAY = 3 days;

    IStagedProposalProcessor internal slow;

    function setUp() public override {
        super.setUp();
        slow = IStagedProposalProcessor(record.slowSpp);
    }

    function _config() internal override returns (Config memory c) {
        c = super._config();
        c.slowDelay = DELAY;
        c.slowSppMetadata = "slow path";
    }

    // ------------------------------------------------------------ the slow path

    function testSlowPathExecutesAfterTheDelayWithoutPqApprovals() public {
        uint256 id = _proposeSlow(_setAction(7));
        assertEq(slow.getBodyProposalId(id, 0, address(pq)), 0, "the PQ multisig isn't asked");
        _approveSlow(id, 2);
        slow.advanceProposal(id);

        vm.warp(block.timestamp + DELAY - 1);
        assertFalse(slow.canExecute(id));
        vm.expectRevert(abi.encodeWithSelector(IStagedProposalProcessor.ProposalExecutionForbidden.selector, id));
        slow.execute(id);

        vm.warp(block.timestamp + 1);
        slow.execute(id);
        assertEq(target.value(), 7);
        assertEq(target.lastCaller(), address(dao));
    }

    function testSlowPathNeedsTheConventionalThreshold() public {
        uint256 id = _proposeSlow(_setAction(7));
        _approveSlow(id, 1);
        vm.warp(block.timestamp + DELAY + 1);
        vm.expectRevert();
        slow.advanceProposal(id);
        assertFalse(slow.canExecute(id));
    }

    /// Approving doesn't start the clock. Someone has to advance the proposal, and anyone can.
    function testTheDelayStartsWhenTheProposalIsAdvanced() public {
        uint256 id = _proposeSlow(_setAction(7));
        _approveSlow(id, 2);
        vm.warp(block.timestamp + DELAY + 1);
        assertFalse(slow.canExecute(id));

        vm.prank(makeAddr("anyone"));
        slow.advanceProposal(id);
        assertFalse(slow.canExecute(id));
        vm.warp(block.timestamp + DELAY);
        assertTrue(slow.canExecute(id));
    }

    function testAWaitingProposalExpires() public {
        uint256 id = _startDelay(_setAction(7));
        vm.warp(block.timestamp + DELAY + record.maxAdvance + 1);
        assertFalse(slow.canExecute(id));
        assertEq(uint8(slow.state(id)), uint8(IStagedProposalProcessor.ProposalState.Expired));
    }

    function testPqMembersCanProposeOnTheSlowPath() public {
        bytes memory create = abi.encodeCall(
            IStagedProposalProcessor.createProposal, ("ipfs://metadata", _setAction(7), 0, 0, new bytes[][](0))
        );
        assertTrue(_runPq(0, address(slow), create));
    }

    // ------------------------------------------------------------ canceling

    function testAnyConventionalMemberCanCancelDuringTheDelay() public {
        for (uint256 i = 0; i < 3; ++i) {
            uint256 snapshot = vm.snapshotState();
            uint256 id = _startDelay(_setAction(7));
            vm.prank(record.members[i].eoa);
            slow.cancel(id);

            vm.warp(block.timestamp + DELAY + 1);
            assertFalse(slow.canExecute(id));
            vm.expectRevert();
            slow.execute(id);
            assertEq(target.value(), 0);
            vm.revertToState(snapshot);
        }
    }

    function testNobodyElseCanCancel() public {
        uint256 id = _startDelay(_setAction(7));
        address outsider = makeAddr("outsider");
        vm.expectRevert(abi.encodeWithSelector(IDAO.DaoUnauthorized.selector, dao, slow, outsider, Permissions.CANCEL));
        vm.prank(outsider);
        slow.cancel(id);

        // A PQ account can't either: whoever forges PQ signatures must not be able to block the fallback.
        assertFalse(_runPq(0, address(slow), abi.encodeCall(IStagedProposalProcessor.cancel, (id))));
        vm.warp(block.timestamp + DELAY);
        assertTrue(slow.canExecute(id));
    }

    function testNothingCanBeCanceledBeforeTheDelayStarts() public {
        uint256 id = _proposeSlow(_setAction(7));
        _approveSlow(id, 2);
        vm.expectRevert(abi.encodeWithSelector(IStagedProposalProcessor.ProposalCanNotBeCancelled.selector, id, 0));
        vm.prank(record.members[0].eoa);
        slow.cancel(id);
    }

    /// The right to cancel follows the conventional multisig's member list by itself.
    function testCancelingFollowsMemberChanges() public {
        address carol = record.members[2].eoa;
        address dave = _eoa("dave");
        address[] memory one = new address[](1);
        Action[] memory a = new Action[](2);
        one[0] = dave;
        a[0] = Action(address(conventional), 0, abi.encodeCall(IMultisig.addAddresses, (one)));
        one[0] = carol;
        a[1] = Action(address(conventional), 0, abi.encodeCall(IMultisig.removeAddresses, (one)));
        _govern(a);

        uint256 id = _startDelay(_setAction(7));
        vm.expectRevert(abi.encodeWithSelector(IDAO.DaoUnauthorized.selector, dao, slow, carol, Permissions.CANCEL));
        vm.prank(carol);
        slow.cancel(id);
        vm.prank(dave);
        slow.cancel(id);
        assertEq(uint8(slow.state(id)), uint8(IStagedProposalProcessor.ProposalState.Canceled));
    }

    // ------------------------------------------------------------ the fast path

    function testFastPathStillExecutesAtOnce() public {
        uint256 id = _propose(_setAction(9));
        _approveConventional(id, 2);
        assertFalse(spp.canExecute(id), "the fast path needs the PQ multisig");
        _approvePq(id, 2);
        spp.execute(id);
        assertEq(target.value(), 9);
    }

    /// A proposal belongs to the path it was created on. To speed one up, members propose the action
    /// again on the fast path, and have to cancel the slow one, or it runs a second time.
    function testAnActionMovedToTheFastPathRunsTwiceUnlessTheSlowOneIsCanceled() public {
        uint256 slowId = _startDelay(_setAction(7));
        _govern(_setAction(7));
        assertEq(target.value(), 7);
        _govern(_setAction(1));

        vm.warp(block.timestamp + DELAY);
        slow.execute(slowId);
        assertEq(target.value(), 7, "the slow proposal ran too");
    }

    function testFastPathCanRemoveTheSlowPath() public {
        uint256 slowId = _startDelay(_setAction(7));
        _govern(_actions(address(dao), abi.encodeCall(IDAO.revoke, (address(dao), address(slow), Permissions.EXECUTE))));
        vm.warp(block.timestamp + DELAY);
        vm.expectRevert();
        slow.execute(slowId);
        assertEq(target.value(), 0);
    }

    // ------------------------------------------------------------ the check

    function testTheCheckPassesWhenTheRecordDeclaresTheSlowPath() public {
        _assertCheckPasses();
    }

    function testRecordWithASlowPathSurvivesARoundTripThroughJson() public {
        string memory path = "deployments/local/test-roundtrip-slow.json";
        vm.createDir("deployments/local", true);
        Records.save(record, path);
        Record memory loaded = Records.load(path);
        vm.removeFile(path);
        assertEq(abi.encode(loaded), abi.encode(record));
    }

    /// A record that leaves the slow path out describes the plain double multisig, which this isn't.
    function testCatchesASlowPathTheRecordDoesNotDeclare() public {
        record.slowSpp = address(0);
        record.slowSppCondition = address(0);
        record.slowDelay = 0;
        _assertFinding("[R2] unexpected permission: EXECUTE on the DAO");
    }

    function testCatchesAChangedDelay() public {
        IStagedProposalProcessor.Stage[] memory s = _stages();
        s[1].minAdvance = 1;
        _assertStageFinding(s, "[R9] the slow path's delay differs from the record");
    }

    function testCatchesAWeakenedSlowPath() public {
        IStagedProposalProcessor.Stage[] memory s = _stages();
        s[0].approvalThreshold = 0;
        _assertStageFinding(s, "[R9] the slow path's first stage isn't an approval by the conventional multisig");

        s = _stages();
        s[0].bodies[0] = IStagedProposalProcessor.Body({
            addr: address(this),
            isManual: true,
            tryAdvance: false,
            resultType: IStagedProposalProcessor.ResultType.Approval
        });
        _assertStageFinding(s, "[R9] the slow path's first stage isn't an approval by the conventional multisig");

        s = _stages();
        s[0].editable = true;
        _assertStageFinding(s, "[R9] the slow path's first stage is editable or cancelable");

        s = _stages();
        s[1].cancelable = false;
        _assertStageFinding(s, "[R9] proposals can't be canceled during the delay");

        s = _stages();
        s[1].editable = true;
        _assertStageFinding(s, "[R9] proposals can be edited during the delay");

        s = _stages();
        s[1].maxAdvance = 365 days;
        _assertStageFinding(s, "[R9] the timing of the slow path's delay stage differs from the record");

        IStagedProposalProcessor.Stage[] memory one = new IStagedProposalProcessor.Stage[](1);
        one[0] = _stages()[0];
        _assertStageFinding(one, "[R9] the slow SPP doesn't have exactly two stages");
    }

    function testCatchesMembersWhoCanNoLongerCancel() public {
        vm.prank(address(dao));
        dao.revoke(address(slow), ANY_ADDR, Permissions.CANCEL);
        _assertFinding("[R9] missing permission: CANCEL on the slow SPP for anyone if being a conventional member");
    }

    function testCatchesAnotherCanceler() public {
        vm.prank(address(dao));
        dao.grant(address(slow), makeAddr("backdoor"), Permissions.CANCEL);
        _assertFinding("[R9] unexpected permission: CANCEL on the slow SPP");
    }

    function testCatchesASlowPathThatAsksThePqMultisigToo() public {
        vm.prank(address(dao));
        dao.grant(address(pq), address(slow), Permissions.CREATE_PROPOSAL);
        _assertFinding("[R9] unexpected permission: CREATE_PROPOSAL on the PQ multisig for the slow SPP");
    }

    function testCatchesOpenProposalCreationOnTheSlowPath() public {
        vm.prank(address(dao));
        IRuledCondition(record.slowSppCondition).updateRules(new IRuledCondition.Rule[](0));
        _assertFinding("[R7] the slow SPP's proposal creation rules");
    }

    // ------------------------------------------------------------ helpers

    function _proposeSlow(Action[] memory actions) private returns (uint256 id) {
        vm.prank(record.members[0].eoa);
        id = slow.createProposal("ipfs://metadata", actions, 0, 0, new bytes[][](0));
    }

    function _approveSlow(uint256 id, uint256 approvals) private {
        uint256 bodyId = slow.getBodyProposalId(id, 0, address(conventional));
        for (uint256 i = 0; i < approvals; ++i) {
            vm.prank(record.members[i].eoa);
            conventional.approve(bodyId, false);
        }
    }

    function _startDelay(Action[] memory actions) private returns (uint256 id) {
        id = _proposeSlow(actions);
        _approveSlow(id, 2);
        slow.advanceProposal(id);
    }

    /// Passes a proposal on the fast path.
    function _govern(Action[] memory a) private {
        uint256 id = _propose(a);
        _approveConventional(id, 2);
        _approvePq(id, 2);
        spp.execute(id);
        _nextBlock();
    }

    function _stages() private view returns (IStagedProposalProcessor.Stage[] memory) {
        return slow.getStages(slow.getCurrentConfigIndex());
    }

    function _assertStageFinding(IStagedProposalProcessor.Stage[] memory stages, string memory expected) private {
        vm.prank(address(dao));
        slow.updateStages(stages);
        _assertFinding(expected);
    }
}
