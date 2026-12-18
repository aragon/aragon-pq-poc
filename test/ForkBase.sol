// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import "../src/interfaces/IAragon.sol";
import "../src/interfaces/IPQAccount.sol";
import {GovernanceDeployment} from "../src/GovernanceDeployment.sol";
import {Checker, LogEntry} from "../script/lib/Checker.sol";
import {Deployer} from "../script/lib/Deployer.sol";
import {PQStack} from "../script/lib/PQStack.sol";
import "../script/lib/Records.sol";

contract Target {
    uint256 public value;
    address public lastCaller;

    function set(uint256 newValue) external {
        value = newValue;
        lastCaller = msg.sender;
    }
}

/// @notice A 2-of-3 + 2-of-3 setup on a Sepolia fork, with real PQ signatures from EthLabs'
///         reference signer. Keys here derive from public strings. Never use them for anything real.
abstract contract ForkBase is Test {
    string private constant SIGNER = "lib/PQAI-Accounts/signers/leansphincs-ethlib/leansphincs.py";
    string private constant DEFAULT_RPC = "https://ethereum-sepolia-rpc.publicnode.com";

    Network internal network;
    Record internal record;
    GovernanceDeployment internal deployment;

    IDAO internal dao;
    IStagedProposalProcessor internal spp;
    IMultisig internal conventional;
    IMultisig internal pq;
    IEntryPoint internal entryPoint;

    Target internal target;
    /// Pays gas for PQ approvals. Has no authority, and no code: EntryPoint v0.9 requires that.
    address internal submitter = makeAddr("pq-aragon submitter");

    LogEntry[] private _daoLogs;

    function setUp() public virtual {
        vm.createSelectFork(vm.envOr("SEPOLIA_RPC_URL", DEFAULT_RPC));
        network = Records.loadNetwork();
        entryPoint = IEntryPoint(network.entryPoint);
        target = new Target();

        Config memory c = _config();
        vm.recordLogs();
        PQStack.Stack memory stack;
        (deployment, stack) = Deployer.deploy(network, c);
        Record memory r = Records.build(deployment, block.number, stack.accountFactory, c);
        _setRecord(r);

        dao = IDAO(r.dao);
        spp = IStagedProposalProcessor(r.spp);
        conventional = IMultisig(r.conventionalMultisig);
        pq = IMultisig(r.pqMultisig);
        _collectLogs();

        // Multisigs refuse proposals in the block of their last settings change.
        _nextBlock();
    }

    function _config() internal virtual returns (Config memory c) {
        c.conventionalMinApprovals = 2;
        c.pqMinApprovals = 2;
        c.minAdvance = 0;
        c.voteDuration = 7 days;
        c.maxAdvance = 30 days;
        c.members = new ConfigMember[](3);
        string[3] memory names = ["alice", "bob", "carol"];
        for (uint256 i = 0; i < 3; ++i) {
            c.members[i] = ConfigMember(names[i], _eoa(names[i]), _publicKey(_seed(names[i])));
        }
    }

    /// The check only accepts conventional members that have sent a transaction.
    function _eoa(string memory name) internal returns (address a) {
        a = makeAddr(string.concat("pq-aragon test ", name));
        if (vm.getNonce(a) == 0) vm.setNonce(a, 1);
    }

    function _seed(string memory name) internal pure returns (bytes32) {
        return keccak256(bytes(string.concat("pq-aragon test seed ", name)));
    }

    function _setRecord(Record memory r) private {
        delete record.members;
        record.chainId = r.chainId;
        record.deployBlock = r.deployBlock;
        record.deployment = r.deployment;
        record.dao = r.dao;
        record.conventionalMultisig = r.conventionalMultisig;
        record.pqMultisig = r.pqMultisig;
        record.spp = r.spp;
        record.conventionalCondition = r.conventionalCondition;
        record.pqCondition = r.pqCondition;
        record.sppCondition = r.sppCondition;
        record.pqAccountFactory = r.pqAccountFactory;
        record.conventionalMinApprovals = r.conventionalMinApprovals;
        record.pqMinApprovals = r.pqMinApprovals;
        record.minAdvance = r.minAdvance;
        record.voteDuration = r.voteDuration;
        record.maxAdvance = r.maxAdvance;
        record.slowSpp = r.slowSpp;
        record.slowSppCondition = r.slowSppCondition;
        record.slowDelay = r.slowDelay;
        for (uint256 i = 0; i < r.members.length; ++i) {
            record.members.push(r.members[i]);
        }
    }

    function _nextBlock() internal {
        vm.roll(block.number + 1);
        vm.warp(block.timestamp + 12);
    }

    // ------------------------------------------------------------ checker

    /// Takes the logs recorded so far and keeps the DAO's, like Check.s.sol gets them from the RPC.
    function _collectLogs() internal returns (Vm.Log[] memory logs) {
        logs = vm.getRecordedLogs();
        for (uint256 i = 0; i < logs.length; ++i) {
            if (logs[i].emitter == address(dao)) _daoLogs.push(LogEntry(logs[i].topics, logs[i].data));
        }
    }

    function _findings() internal returns (string[] memory) {
        _collectLogs();
        return new Checker().check(network, record, _daoLogs);
    }

    function _assertCheckPasses() internal {
        string[] memory findings = _findings();
        for (uint256 i = 0; i < findings.length; ++i) {
            emit log(findings[i]);
        }
        assertEq(findings.length, 0, "the check should pass");
    }

    function _assertFinding(string memory expected) internal {
        string[] memory findings = _findings();
        for (uint256 i = 0; i < findings.length; ++i) {
            if (vm.contains(findings[i], expected)) return;
            emit log(findings[i]);
        }
        fail(string.concat("the check should report: ", expected));
    }

    function _dropFirstDaoLogs(uint256 n) internal {
        for (uint256 i = n; i < _daoLogs.length; ++i) {
            _daoLogs[i - n] = _daoLogs[i];
        }
        for (uint256 i = 0; i < n; ++i) {
            _daoLogs.pop();
        }
    }

    // ------------------------------------------------------------ proposals

    function _actions(address to, bytes memory data) internal pure returns (Action[] memory a) {
        a = new Action[](1);
        a[0] = Action(to, 0, data);
    }

    function _setAction(uint256 value) internal view returns (Action[] memory) {
        return _actions(address(target), abi.encodeCall(Target.set, (value)));
    }

    function _propose(Action[] memory actions) internal returns (uint256 sppId) {
        vm.prank(record.members[0].eoa);
        sppId = spp.createProposal("ipfs://metadata", actions, 0, 0, new bytes[][](0));
    }

    function _approveConventional(uint256 sppId, uint256 approvals) internal {
        uint256 id = spp.getBodyProposalId(sppId, 0, address(conventional));
        for (uint256 i = 0; i < approvals; ++i) {
            vm.prank(record.members[i].eoa);
            conventional.approve(id, false);
        }
    }

    function _approvePq(uint256 sppId, uint256 approvals) internal {
        uint256 id = spp.getBodyProposalId(sppId, 0, address(pq));
        for (uint256 i = 0; i < approvals; ++i) {
            assertTrue(_runPq(i, address(pq), abi.encodeCall(IMultisig.approve, (id, false))), "PQ approval failed");
        }
    }

    // ------------------------------------------------------------ PQ accounts

    /// Sends a zero-fee UserOperation from member `i`'s PQ account, deploying it if needed.
    function _runPq(uint256 i, address to, bytes memory data) internal returns (bool success) {
        return _runPqAs(i, _seed(record.members[i].name), to, data);
    }

    function _runPqAs(uint256 i, bytes32 seed, address to, bytes memory data) internal returns (bool success) {
        PackedUserOperation memory op = _userOp(i, to, data);
        op.signature = _pqSignature(seed, entryPoint.getUserOpHash(op));
        return _submit(op);
    }

    function _userOp(uint256 i, address to, bytes memory data) internal view returns (PackedUserOperation memory op) {
        Member memory m = record.members[i];
        op.sender = m.pqAccount;
        op.nonce = entryPoint.getNonce(m.pqAccount, 0);
        if (m.pqAccount.code.length == 0) {
            op.initCode = abi.encodePacked(
                record.pqAccountFactory, abi.encodeCall(IPQAccountFactory.createAccount, (m.pqPublicKey, 0))
            );
        }
        op.callData = abi.encodeCall(IPQAccount.execute, (to, 0, data));
        // (verificationGasLimit, callGasLimit). Generous, because Amsterdam made creating state expensive,
        // and free, because the account pays no fee.
        op.accountGasLimits = bytes32((uint256(3_000_000) << 128) | uint256(8_000_000));
        op.preVerificationGas = 0;
        op.gasFees = bytes32(0);
    }

    function _submit(PackedUserOperation memory op) internal returns (bool success) {
        _collectLogs();
        PackedUserOperation[] memory ops = new PackedUserOperation[](1);
        ops[0] = op;
        vm.prank(submitter, submitter);
        entryPoint.handleOps(ops, payable(submitter));
        Vm.Log[] memory logs = _collectLogs();
        for (uint256 i = 0; i < logs.length; ++i) {
            if (logs[i].emitter == address(entryPoint) && logs[i].topics[0] == IEntryPoint.UserOperationEvent.selector)
            {
                (, success,,) = abi.decode(logs[i].data, (uint256, bool, uint256, uint256));
                return success;
            }
        }
        fail("no UserOperationEvent");
    }

    function _pqSignature(bytes32 seed, bytes32 hash) internal returns (bytes memory sig) {
        (, sig) = abi.decode(_signer("sign", vm.toString(seed), vm.toString(hash)), (bytes32, bytes));
    }

    function _publicKey(bytes32 seed) internal returns (bytes32) {
        return bytes32(_signer("keygen", vm.toString(seed), ""));
    }

    function _signer(string memory command, string memory a, string memory b) private returns (bytes memory) {
        bool two = bytes(b).length != 0;
        string[] memory c = new string[](two ? 7 : 6);
        c[0] = "env";
        c[1] = "LEANSPHINCS_CACHE=cache/leansphincs";
        c[2] = "python3";
        c[3] = SIGNER;
        c[4] = command;
        c[5] = a;
        if (two) c[6] = b;
        return vm.ffi(c);
    }
}
