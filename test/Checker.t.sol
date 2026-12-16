// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import "./ForkBase.sol";
import {PQAccountConfig} from "../script/PQAccountConfig.s.sol";

/// @notice The check passes on a fresh deployment and catches each requirement being broken.
contract CheckerTest is ForkBase {
    function testPassesOnAFreshDeployment() public {
        _assertCheckPasses();
    }

    function testRecordSurvivesARoundTripThroughJson() public {
        string memory path = "deployments/local/test-roundtrip.json";
        vm.createDir("deployments/local", true);
        Records.save(record, path);
        Record memory loaded = Records.load(path);
        vm.removeFile(path);
        assertEq(abi.encode(loaded), abi.encode(record));
    }

    /// The TypeScript tools compute account addresses from this file.
    function testPQAccountConfigIsCurrent() public {
        PQAccountConfig c = new PQAccountConfig();
        assertEq(vm.readFile(c.PATH()), c.json(), "stale: run `make pq-config`");
        assertEq(
            vm.parseJsonAddress(c.json(), ".accountImplementation"),
            IPQAccountFactory(record.pqAccountFactory).accountImplementation()
        );
    }

    // R1
    function testCatchesAMultisigThatCanExecute() public {
        address[2] memory bodies = [address(conventional), address(pq)];
        for (uint256 i = 0; i < 2; ++i) {
            uint256 snapshot = vm.snapshotState();
            _grant(address(dao), bodies[i], Permissions.EXECUTE);
            _assertFinding(
                i == 0
                    ? "[R1] unexpected permission: EXECUTE on the DAO for the conventional multisig"
                    : "[R1] unexpected permission: EXECUTE on the DAO for the PQ multisig"
            );
            vm.revertToState(snapshot);
        }
    }

    // R2
    function testCatchesAnotherExecutor() public {
        _grant(address(dao), makeAddr("backdoor"), Permissions.EXECUTE);
        _assertFinding("[R2] unexpected permission: EXECUTE on the DAO");
    }

    function testCatchesRootLeftWithTheSetupProcessor() public {
        _grant(address(dao), network.pluginSetupProcessor, Permissions.ROOT);
        _assertFinding("[R2] unexpected permission: ROOT on the DAO");
    }

    function testCatchesSppWithoutExecute() public {
        vm.prank(address(dao));
        dao.revoke(address(dao), address(spp), Permissions.EXECUTE);
        _assertFinding("[R2] missing permission: EXECUTE on the DAO for SPP");
    }

    // R3
    function testCatchesDirectProposalsInAMultisig() public {
        _grant(address(pq), record.members[0].eoa, Permissions.CREATE_PROPOSAL);
        _assertFinding("[R3] unexpected permission: CREATE_PROPOSAL on the PQ multisig");
    }

    // R4, R5
    function testCatchesAWeakenedStage() public {
        IStagedProposalProcessor.Stage[] memory s = _stages();
        s[0].approvalThreshold = 1;
        _assertStageFinding(s, "[R4] the stage doesn't require two approvals");

        s = _stages();
        s[0].vetoThreshold = 1;
        _assertStageFinding(s, "[R4] the stage has a veto threshold");

        s = _stages();
        s[0].bodies[1].addr = address(this);
        s[0].bodies[1].isManual = true;
        _assertStageFinding(s, "[R4] the stage's bodies aren't the two multisigs");
        _assertStageFinding(s, "[R4] a body is manual");

        s = _stages();
        s[0].bodies[1].resultType = IStagedProposalProcessor.ResultType.Veto;
        _assertStageFinding(s, "[R4] a body vetoes instead of approving");

        s = _stages();
        s[0].bodies[0].tryAdvance = true;
        _assertStageFinding(s, "[R4] a body advances the stage when it reports");

        s = _stages();
        s[0].editable = true;
        _assertStageFinding(s, "[R5] the stage is editable");

        s = _stages();
        s[0].cancelable = true;
        _assertStageFinding(s, "[R5] the stage is cancelable");

        s = _stages();
        s[0].maxAdvance = 365 days;
        _assertStageFinding(s, "[R7] the stage's timing differs from the record");
    }

    function _stages() private view returns (IStagedProposalProcessor.Stage[] memory) {
        return spp.getStages(spp.getCurrentConfigIndex());
    }

    function _assertStageFinding(IStagedProposalProcessor.Stage[] memory stages, string memory expected) private {
        vm.prank(address(dao));
        spp.updateStages(stages);
        _assertFinding(expected);
    }

    // R6
    function testCatchesAConventionalMemberThatIsNotAPlainEoa() public {
        address alice = record.members[0].eoa;
        uint256 snapshot = vm.snapshotState();
        vm.etch(alice, abi.encodePacked(hex"ef0100", address(target))); // an EIP-7702 delegation
        _assertFinding("[R6] alice: the conventional member's EOA delegates to code");
        vm.etch(alice, address(target).code);
        _assertFinding("[R6] alice: the conventional member is a contract, not an EOA");
        vm.revertToState(snapshot);

        // It could be a smart wallet that isn't deployed yet.
        vm.resetNonce(alice);
        _assertFinding("[R6] alice: the conventional member's address has never sent a transaction");
    }

    function testCatchesAMemberThatIsNotAPqAccount() public {
        record.members[2].pqAccount = record.members[2].eoa;
        _assertFinding("[R6] carol: not an immutable PQ account with the recorded key");
        _assertFinding("[R7] PQ multisig: carol isn't a member");
    }

    function testCatchesAMemberListedTwice() public {
        record.members[1] = record.members[0];
        _assertFinding("[R6] alice and alice share a key");
    }

    function testCatchesAForeignAccountFactory() public {
        record.pqAccountFactory = address(new FakeFactory(record.pqAccountFactory));
        _assertFinding("[R6] the PQ account factory isn't this repo's build");
    }

    // R7
    function testCatchesAnOutsiderWithSettingsAccess() public {
        _grant(address(conventional), makeAddr("backdoor"), Permissions.UPDATE_MULTISIG_SETTINGS);
        _assertFinding("[R7] unexpected permission: UPDATE_MULTISIG_SETTINGS on the conventional multisig");
    }

    function testCatchesOpenProposalCreation() public {
        vm.prank(address(dao));
        IRuledCondition(record.sppCondition).updateRules(new IRuledCondition.Rule[](0));
        _assertFinding("[R7] SPP's proposal creation rules");
    }

    function testCatchesAnExtraMember() public {
        address[] memory extra = new address[](1);
        extra[0] = makeAddr("extra");
        vm.prank(address(dao));
        pq.addAddresses(extra);
        _assertFinding("[R7] PQ multisig: member count differs from the record");
    }

    function testCatchesTruncatedLogs() public {
        _dropFirstDaoLogs(5);
        _assertFinding("[R7] the DAO's logs are incomplete");
    }

    // R8
    function testCatchesAThresholdThatNeedsEveryMember() public {
        vm.prank(address(dao));
        pq.updateMultisigSettings(IMultisig.MultisigSettings(true, 3));
        record.pqMinApprovals = 3;
        _assertFinding("[R8] PQ multisig: needs every member");
    }

    // ------------------------------------------------------------ helpers

    function _grant(address where, address who, bytes32 id) private {
        vm.prank(address(dao));
        dao.grant(where, who, id);
    }
}

contract FakeFactory {
    IPQAccountFactory private immutable REAL;

    constructor(address real) {
        REAL = IPQAccountFactory(real);
    }

    function accountImplementation() external view returns (address) {
        return REAL.accountImplementation();
    }

    function getAddress(bytes32 k, uint256 s) external view returns (address) {
        return REAL.getAddress(k, s);
    }
}
