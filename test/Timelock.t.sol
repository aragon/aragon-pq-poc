// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import "./ForkBase.sol";

interface IBunkerFactory {
    function createAccount(address[] calldata keys, uint256 salt) external returns (address);
    function getAddress(address[] calldata keys, uint256 salt) external view returns (address);
}

/// @notice Other settings of the setup, built from deployed Aragon contracts only: a slow path added
///         later, the PQ side stopping slow proposals, and lighter PQ approvers.
///
/// It is built as two ways to execute on the same DAO contract:
///  - Fast: the setup this repo deploys. Both multisigs approve, and the action executes at once.
///  - Slow: a second SPP. The conventional multisig approves alone, then the proposal waits out a
///    delay in which the PQ side can stop it.
///
/// Speeding up a proposal means taking the fast path. Who may stop a slow proposal is a choice:
/// here the PQ multisig can veto it, and each conventional member and one PQ account can cancel it.
///
/// This is not the setup the repo deploys: the slow path lets ECDSA approvals alone execute.
/// The check rejects it, because only the fast SPP may execute on the DAO (R2).
contract TimelockTest is ForkBase {
    bytes32 private constant CANCEL = keccak256("CANCEL_PERMISSION");
    uint64 private constant DELAY = 3 days;

    IStagedProposalProcessor internal slow;
    /// A single PQ account that may cancel slow proposals, next to the PQ multisig's veto.
    address internal guardian;

    function setUp() public override {
        super.setUp();
        guardian = record.members[0].pqAccount;

        Action[] memory install;
        (slow, install) = _prepare(_slowInstallData());
        address plugin = address(slow);

        Action[] memory a = new Action[](install.length + 6);
        for (uint256 i = 0; i < install.length; ++i) {
            a[i] = install[i];
        }
        uint256 n = install.length;
        // The slow SPP creates the approval in the conventional multisig and the veto in the PQ one.
        a[n++] = _grant(address(conventional), plugin, Permissions.CREATE_PROPOSAL);
        a[n++] = _grant(address(pq), plugin, Permissions.CREATE_PROPOSAL);
        a[n++] = _grant(plugin, guardian, CANCEL);
        for (uint256 i = 0; i < 3; ++i) {
            a[n++] = _grant(plugin, record.members[i].eoa, CANCEL);
        }
        _govern(a);
    }

    /// Anyone can prepare an installation. Applying it is up to the DAO: these are its actions.
    function _prepare(bytes memory installData) private returns (IStagedProposalProcessor plugin, Action[] memory a) {
        address psp = network.pluginSetupProcessor;
        PluginSetupRef memory ref = network.spp;
        (address created, PreparedSetupData memory data) = IPluginSetupProcessor(psp)
            .prepareInstallation(
                address(dao), IPluginSetupProcessor.PrepareInstallationParams({pluginSetupRef: ref, data: installData})
            );
        plugin = IStagedProposalProcessor(created);

        a = new Action[](3);
        a[0] = _grant(address(dao), psp, Permissions.ROOT);
        a[1] = Action(
            psp,
            0,
            abi.encodeCall(
                IPluginSetupProcessor.applyInstallation,
                (
                    address(dao),
                    IPluginSetupProcessor.ApplyInstallationParams({
                        pluginSetupRef: ref,
                        plugin: created,
                        permissions: data.permissions,
                        helpersHash: keccak256(abi.encode(data.helpers))
                    })
                )
            )
        );
        a[2] = Action(address(dao), 0, abi.encodeCall(IDAO.revoke, (address(dao), psp, Permissions.ROOT)));
    }

    function _grant(address where, address who, bytes32 permission) private view returns (Action memory) {
        return Action(address(dao), 0, abi.encodeCall(IDAO.grant, (where, who, permission)));
    }

    /// Passes a proposal on the fast path.
    function _govern(Action[] memory a) private {
        uint256 id = _propose(a);
        _approveConventional(id, 2);
        _approvePq(id, 2);
        spp.execute(id);
        _nextBlock();
    }

    function _slowInstallData() private view returns (bytes memory) {
        IStagedProposalProcessor.Stage[] memory stages = new IStagedProposalProcessor.Stage[](2);

        // Stage 0: the conventional multisig approves, as it does today.
        stages[0] = IStagedProposalProcessor.Stage({
            bodies: new IStagedProposalProcessor.Body[](1),
            maxAdvance: 30 days,
            minAdvance: 0,
            voteDuration: 7 days,
            approvalThreshold: 1,
            vetoThreshold: 0,
            cancelable: false,
            editable: false
        });
        stages[0].bodies[0] = IStagedProposalProcessor.Body({
            addr: address(conventional),
            isManual: false,
            tryAdvance: false,
            resultType: IStagedProposalProcessor.ResultType.Approval
        });

        // Stage 1: nothing to approve. It passes after the delay unless the PQ multisig vetoes.
        stages[1] = IStagedProposalProcessor.Stage({
            bodies: new IStagedProposalProcessor.Body[](1),
            maxAdvance: 30 days,
            minAdvance: DELAY,
            voteDuration: DELAY,
            approvalThreshold: 0,
            vetoThreshold: 1,
            cancelable: true,
            editable: false
        });
        stages[1].bodies[0] = IStagedProposalProcessor.Body({
            addr: address(pq), isManual: false, tryAdvance: false, resultType: IStagedProposalProcessor.ResultType.Veto
        });

        return abi.encode(
            bytes("slow path"),
            stages,
            deployment.creationRules(record.conventionalCondition, record.pqCondition),
            TargetConfig({target: address(dao), operation: Operation.Call})
        );
    }

    // ------------------------------------------------------------ helpers

    function _proposeSlow(uint256 value) private returns (uint256 id) {
        vm.prank(record.members[0].eoa);
        id = slow.createProposal("ipfs://slow", _setAction(value), 0, 0, new bytes[][](0));
    }

    /// The conventional multisig approves, and anyone starts the delay.
    function _approveAndStartDelay(uint256 id) private {
        uint256 bodyId = slow.getBodyProposalId(id, 0, address(conventional));
        for (uint256 i = 0; i < 2; ++i) {
            vm.prank(record.members[i].eoa);
            conventional.approve(bodyId, false);
        }
        vm.prank(makeAddr("anyone"));
        slow.advanceProposal(id);
    }

    // ------------------------------------------------------------ the slow path

    function testSlowPathExecutesAfterTheDelayWithoutPqApprovals() public {
        uint256 id = _proposeSlow(42);
        assertFalse(slow.canExecute(id));
        _approveAndStartDelay(id);

        vm.warp(block.timestamp + DELAY - 1);
        assertFalse(slow.canExecute(id), "the delay isn't over");
        vm.expectRevert();
        slow.execute(id);

        vm.warp(block.timestamp + 1);
        assertTrue(slow.canExecute(id));
        vm.prank(makeAddr("anyone"));
        slow.execute(id);
        assertEq(target.value(), 42);
        assertEq(target.lastCaller(), address(dao));
    }

    function testDelayStartsOnlyOnceSomeoneAdvances() public {
        uint256 id = _proposeSlow(42);
        uint256 bodyId = slow.getBodyProposalId(id, 0, address(conventional));
        for (uint256 i = 0; i < 2; ++i) {
            vm.prank(record.members[i].eoa);
            conventional.approve(bodyId, false);
        }
        // Approved, but nobody advanced: waiting doesn't count.
        vm.warp(block.timestamp + DELAY + 1);
        assertFalse(slow.canExecute(id));
        slow.advanceProposal(id);
        assertFalse(slow.canExecute(id));
        vm.warp(block.timestamp + DELAY);
        assertTrue(slow.canExecute(id));
    }

    function testSlowPathNeedsTheConventionalThreshold() public {
        uint256 id = _proposeSlow(42);
        uint256 bodyId = slow.getBodyProposalId(id, 0, address(conventional));
        vm.prank(record.members[0].eoa);
        conventional.approve(bodyId, false);
        vm.expectRevert();
        slow.advanceProposal(id);
        vm.warp(block.timestamp + DELAY + 1);
        assertFalse(slow.canExecute(id));
    }

    // ------------------------------------------------------------ stopping a proposal

    function testPqMultisigVetoStopsASlowProposal() public {
        uint256 id = _proposeSlow(666);
        _approveAndStartDelay(id);

        // The veto is a proposal that the slow SPP created in the PQ multisig. Reaching its
        // threshold is the veto. Nobody has to execute it.
        uint256 vetoId = slow.getBodyProposalId(id, 1, address(pq));
        for (uint256 i = 0; i < 2; ++i) {
            assertTrue(_runPq(i, address(pq), abi.encodeCall(IMultisig.approve, (vetoId, false))));
        }

        vm.warp(block.timestamp + DELAY + 1);
        assertFalse(slow.canExecute(id));
        vm.expectRevert();
        slow.execute(id);
        assertEq(target.value(), 0);
    }

    function testOnePqApprovalIsNoVeto() public {
        uint256 id = _proposeSlow(42);
        _approveAndStartDelay(id);
        uint256 vetoId = slow.getBodyProposalId(id, 1, address(pq));
        assertTrue(_runPq(0, address(pq), abi.encodeCall(IMultisig.approve, (vetoId, false))));
        vm.warp(block.timestamp + DELAY);
        assertTrue(slow.canExecute(id));
    }

    function testGuardianCancelsASlowProposal() public {
        uint256 id = _proposeSlow(666);
        _approveAndStartDelay(id);

        assertTrue(_runPq(0, address(slow), abi.encodeCall(IStagedProposalProcessor.cancel, (id))));
        assertEq(uint256(slow.state(id)), uint256(IStagedProposalProcessor.ProposalState.Canceled));

        vm.warp(block.timestamp + DELAY + 1);
        vm.expectRevert();
        slow.execute(id);
        assertEq(target.value(), 0);
    }

    function testOneConventionalMemberCancelsASlowProposal() public {
        uint256 id = _proposeSlow(666);
        _approveAndStartDelay(id);
        vm.prank(record.members[2].eoa);
        slow.cancel(id);

        vm.warp(block.timestamp + DELAY + 1);
        vm.expectRevert();
        slow.execute(id);
        assertEq(target.value(), 0);
    }

    function testOutsidersCannotCancel() public {
        uint256 id = _proposeSlow(42);
        _approveAndStartDelay(id);
        vm.prank(makeAddr("anyone"));
        vm.expectRevert();
        slow.cancel(id);
    }

    function testCannotCancelBeforeTheDelayStage() public {
        uint256 id = _proposeSlow(42);
        // Stage 0 isn't cancelable, so the guardian can't block proposals before they are approved.
        assertFalse(_runPq(0, address(slow), abi.encodeCall(IStagedProposalProcessor.cancel, (id))));
    }

    // ------------------------------------------------------------ the fast path

    function testFastPathStillExecutesAtOnce() public {
        uint256 id = _propose(_setAction(7));
        _approveConventional(id, 2);
        _approvePq(id, 2);
        spp.execute(id);
        assertEq(target.value(), 7);
    }

    /// A stopped slow proposal doesn't stop the same action on the fast path.
    function testFastPathIsNotAffectedByAVetoOnTheSlowOne() public {
        uint256 slowId = _proposeSlow(7);
        _approveAndStartDelay(slowId);
        assertTrue(_runPq(0, address(slow), abi.encodeCall(IStagedProposalProcessor.cancel, (slowId))));

        uint256 id = _propose(_setAction(7));
        _approveConventional(id, 2);
        _approvePq(id, 2);
        spp.execute(id);
        assertEq(target.value(), 7);
    }

    /// Speeding up means proposing the same action on the fast path. The slow proposal stays
    /// alive, so it has to be cancelled, or the action runs twice.
    function testAnActionMovedToTheFastPathRunsTwiceUnlessTheSlowProposalIsCancelled() public {
        uint256 slowId = _proposeSlow(7);
        _approveAndStartDelay(slowId);

        uint256 id = _propose(_setAction(7));
        _approveConventional(id, 2);
        _approvePq(id, 2);
        spp.execute(id);
        assertEq(target.value(), 7);

        vm.warp(block.timestamp + DELAY);
        assertTrue(slow.canExecute(slowId), "the slow proposal is still executable");
    }

    function testFastPathCanRemoveTheSlowPath() public {
        uint256 slowId = _proposeSlow(666);
        _approveAndStartDelay(slowId);

        uint256 id = _propose(
            _actions(address(dao), abi.encodeCall(IDAO.revoke, (address(dao), address(slow), Permissions.EXECUTE)))
        );
        _approveConventional(id, 2);
        _approvePq(id, 2);
        spp.execute(id);

        vm.warp(block.timestamp + DELAY);
        vm.expectRevert();
        slow.execute(slowId);
        assertEq(target.value(), 0);
    }

    /// The slow path can change the setup too, after the delay: here it removes the fast path.
    /// Whoever can stop slow proposals has to watch for this.
    function testSlowPathCanReconfigureTheSetupAfterTheDelay() public {
        vm.prank(record.members[0].eoa);
        uint256 id = slow.createProposal(
            "ipfs://slow",
            _actions(address(dao), abi.encodeCall(IDAO.revoke, (address(dao), address(spp), Permissions.EXECUTE))),
            0,
            0,
            new bytes[][](0)
        );
        _approveAndStartDelay(id);
        vm.warp(block.timestamp + DELAY);
        slow.execute(id);
        assertFalse(dao.hasPermission(address(dao), address(spp), Permissions.EXECUTE, ""));
    }

    // ------------------------------------------------------------ a single account as the PQ approver

    /// The light variant: the fast path needs the conventional multisig and one account, with no
    /// PQ multisig. The account is a "manual" body that reports its approval to SPP itself.
    function _installLightFastPath(address approver) private returns (IStagedProposalProcessor light) {
        IStagedProposalProcessor.Stage[] memory stages = new IStagedProposalProcessor.Stage[](1);
        stages[0] = IStagedProposalProcessor.Stage({
            bodies: new IStagedProposalProcessor.Body[](2),
            maxAdvance: 30 days,
            minAdvance: 0,
            voteDuration: 7 days,
            approvalThreshold: 2,
            vetoThreshold: 0,
            cancelable: false,
            editable: false
        });
        stages[0].bodies[0] = IStagedProposalProcessor.Body({
            addr: address(conventional),
            isManual: false,
            tryAdvance: false,
            resultType: IStagedProposalProcessor.ResultType.Approval
        });
        stages[0].bodies[1] = IStagedProposalProcessor.Body({
            addr: approver, isManual: true, tryAdvance: false, resultType: IStagedProposalProcessor.ResultType.Approval
        });
        Action[] memory install;
        (light, install) = _prepare(
            abi.encode(
                bytes("light fast path"),
                stages,
                deployment.creationRules(record.conventionalCondition, record.pqCondition),
                TargetConfig({target: address(dao), operation: Operation.Call})
            )
        );
        Action[] memory a = new Action[](4);
        for (uint256 i = 0; i < 3; ++i) {
            a[i] = install[i];
        }
        a[3] = _grant(address(conventional), address(light), Permissions.CREATE_PROPOSAL);
        _govern(a);
    }

    function _proposeLight(IStagedProposalProcessor light, uint256 value)
        private
        returns (uint256 id, bytes memory report)
    {
        vm.prank(record.members[0].eoa);
        id = light.createProposal("ipfs://light", _setAction(value), 0, 0, new bytes[][](0));
        report = abi.encodeCall(
            IStagedProposalProcessor.reportProposalResult, (id, 0, IStagedProposalProcessor.ResultType.Approval, false)
        );
    }

    function _approveLight(IStagedProposalProcessor light, uint256 id) private {
        uint256 bodyId = light.getBodyProposalId(id, 0, address(conventional));
        for (uint256 i = 0; i < 2; ++i) {
            vm.prank(record.members[i].eoa);
            conventional.approve(bodyId, false);
        }
    }

    function testOnePqAccountCanBeThePqApprover() public {
        IStagedProposalProcessor light = _installLightFastPath(guardian);
        (uint256 id, bytes memory report) = _proposeLight(light, 9);

        // The PQ approver alone gets nowhere.
        assertTrue(_runPq(0, address(light), report));
        assertFalse(light.canExecute(id));

        _approveLight(light, id);
        assertTrue(light.canExecute(id));
        light.execute(id);
        assertEq(target.value(), 9);
    }

    // ------------------------------------------------------------ a bunker account

    string private constant ETHLABS = "lib/PQAI-Accounts/out/";

    function _ethlabsCode(string memory artifact) private view returns (bytes memory) {
        return vm.parseJsonBytes(vm.readFile(string.concat(ETHLABS, artifact)), ".bytecode.object");
    }

    function _create(bytes memory initCode) private returns (address a) {
        assembly ("memory-safe") {
            a := create(0, add(initCode, 0x20), mload(initCode))
        }
        require(a != address(0), "deployment failed");
    }

    /// EthLabs' bunker account: ECDSA keys that are each used once. A signature names the next key.
    function _bunkerSignature(PackedUserOperation memory op, uint256 key, address next)
        private
        view
        returns (bytes memory)
    {
        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("SimpleBunkerModeAccount"),
                keccak256("1"),
                block.chainid,
                op.sender
            )
        );
        bytes32 structHash = keccak256(
            abi.encode(
                keccak256("BunkerUserOperation(bytes32 userOpHash,address nextSigner)"),
                entryPoint.getUserOpHash(op),
                next
            )
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, keccak256(abi.encodePacked("\x19\x01", domain, structHash)));
        return abi.encodePacked(next, r, s, v);
    }

    function _bunkerOp(address account, bytes memory initCode, address to, bytes memory data)
        private
        view
        returns (PackedUserOperation memory op)
    {
        op.sender = account;
        op.nonce = entryPoint.getNonce(account, 0);
        op.initCode = initCode;
        op.callData = abi.encodeCall(IPQAccount.execute, (to, 0, data));
        op.accountGasLimits = bytes32((uint256(3_000_000) << 128) | uint256(8_000_000));
    }

    /// The PQ approver of the light fast path is EthLabs' bunker account, taken as it is. It signs
    /// with ECDSA, so it relies on a key not being broken between its first use and inclusion.
    function testABunkerAccountCanBeThePqApprover() public {
        address helper = _create(_ethlabsCode("FrameOps.yul/FrameOps.json"));
        address ecdsaVerifier = _create(_ethlabsCode("EcdsaProofVerifier.sol/EcdsaProofVerifier.json"));
        IBunkerFactory factory = IBunkerFactory(
            _create(
                abi.encodePacked(
                    _ethlabsCode("SimpleBunkerModeAccountFactory.sol/SimpleBunkerModeAccountFactory.json"),
                    abi.encode(entryPoint, helper, ecdsaVerifier)
                )
            )
        );

        uint256[3] memory keys =
            [uint256(keccak256("bunker 0")), uint256(keccak256("bunker 1")), uint256(keccak256("bunker 2"))];
        address[] memory initial = new address[](2);
        initial[0] = vm.addr(keys[0]);
        initial[1] = makeAddr("bunker emergency key");
        // The address is known before the account exists, so the setup can name it.
        address bunker = factory.getAddress(initial, 0);
        assertEq(bunker.code.length, 0);

        IStagedProposalProcessor light = _installLightFastPath(bunker);
        (uint256 id, bytes memory report) = _proposeLight(light, 9);
        _approveLight(light, id);
        assertFalse(light.canExecute(id));

        // The first operation deploys the account, approves, and hands over to the second key.
        PackedUserOperation memory op = _bunkerOp(
            bunker,
            abi.encodePacked(address(factory), abi.encodeCall(IBunkerFactory.createAccount, (initial, 0))),
            address(light),
            report
        );
        op.signature = _bunkerSignature(op, keys[0], vm.addr(keys[1]));
        assertTrue(_submit(op));
        assertTrue(light.canExecute(id));
        light.execute(id);
        assertEq(target.value(), 9);

        // The first key is retired: a second approval with it is refused.
        (id, report) = _proposeLight(light, 10);
        _approveLight(light, id);
        op = _bunkerOp(bunker, "", address(light), report);
        op.signature = _bunkerSignature(op, keys[0], vm.addr(keys[2]));
        PackedUserOperation[] memory ops = new PackedUserOperation[](1);
        ops[0] = op;
        vm.prank(submitter, submitter);
        vm.expectRevert();
        entryPoint.handleOps(ops, payable(submitter));
        assertFalse(light.canExecute(id));

        // The second key works, once.
        op.signature = _bunkerSignature(op, keys[1], vm.addr(keys[2]));
        assertTrue(_submit(op));
        light.execute(id);
        assertEq(target.value(), 10);
    }

    /// Only the stage's bodies can veto: a report from any other account is ignored.
    function testAVetoFromOutsideTheBodiesCountsForNothing() public {
        uint256 id = _proposeSlow(42);
        _approveAndStartDelay(id);
        bytes memory report = abi.encodeCall(
            IStagedProposalProcessor.reportProposalResult, (id, 1, IStagedProposalProcessor.ResultType.Veto, false)
        );
        assertTrue(_runPq(1, address(slow), report));
        vm.warp(block.timestamp + DELAY);
        assertTrue(slow.canExecute(id));
    }

    function testTheCheckRejectsThisSetup() public {
        _assertFinding("[R2] unexpected permission: EXECUTE on the DAO");
    }
}
