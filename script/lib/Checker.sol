// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Vm} from "forge-std/Vm.sol";
import "../../src/interfaces/IAragon.sol";
import {PQStack} from "./PQStack.sol";
import {Member, Network, Record} from "./Records.sol";

struct LogEntry {
    bytes32[] topics;
    bytes data;
}

struct Grant {
    address where;
    address who;
    bytes32 permissionId;
    address condition; // ALLOW_FLAG when unconditional
}

/// @title Checker
/// @notice Compares a live setup with its record and reports every violated security requirement.
///         Findings start with the requirement's number, e.g. "[R1]"; README.md lists them.
///
/// The core of it replays every `Granted` and `Revoked` event the DAO has emitted and requires the
/// result to equal the expected permission list exactly. OSx keeps all permissions of the DAO and
/// its plugins in the DAO, so one comparison covers "nobody else can ..." for everything.
contract Checker {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    bytes32 private constant ERC1967_IMPLEMENTATION =
        0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc;

    Grant[] private _live;
    string[] private _findings;

    /// @param daoLogs all logs emitted by the DAO since its creation, in order
    function check(Network memory n, Record memory r, LogEntry[] memory daoLogs) external returns (string[] memory) {
        delete _live;
        delete _findings;

        require(r.chainId == block.chainid, "record is for another chain");
        _checkPermissions(n, r, daoLogs);
        _checkProvenance(n, r);
        _checkSpp(r);
        if (r.slowSpp != address(0)) _checkSlowSpp(r);
        _checkMultisig(n, r, r.conventionalMultisig, r.conventionalMinApprovals, "conventional multisig");
        _checkMultisig(n, r, r.pqMultisig, r.pqMinApprovals, "PQ multisig");
        _checkMembers(n, r);
        return _findings;
    }

    // ------------------------------------------------------------ R1, R2, R3, R7: permissions

    function _checkPermissions(Network memory n, Record memory r, LogEntry[] memory daoLogs) private {
        _replay(daoLogs);

        // A DAO's first permission event is the factory's temporary ROOT grant. If it's missing,
        // the log range starts too late and an earlier grant could be hidden from us.
        bool complete;
        for (uint256 i = 0; i < daoLogs.length && !complete; ++i) {
            bytes32[] memory t = daoLogs[i].topics;
            if (t[0] != IDAO.Granted.selector) continue;
            complete = t[1] == Permissions.ROOT && t[3] == bytes32(uint256(uint160(n.daoFactory)));
            break;
        }
        _expect(complete, "[R7] the DAO's logs are incomplete, so its permissions can't be verified");

        Grant[] memory expected = _expectedGrants(r);
        for (uint256 i = 0; i < _live.length; ++i) {
            Grant memory g = _live[i];
            bool known;
            for (uint256 j = 0; j < expected.length && !known; ++j) {
                known = _same(g, expected[j]) && g.condition == expected[j].condition;
            }
            if (!known) _fail(string.concat(_requirementOf(r, g), " unexpected permission: ", _describe(r, g)));
        }
        for (uint256 j = 0; j < expected.length; ++j) {
            bool present;
            for (uint256 i = 0; i < _live.length && !present; ++i) {
                present = _same(_live[i], expected[j]) && _live[i].condition == expected[j].condition;
            }
            if (!present) {
                _fail(string.concat(_requirementOf(r, expected[j]), " missing permission: ", _describe(r, expected[j])));
            }
        }

        // Ask the DAO directly about the two that matter most, in case the RPC withheld logs.
        _expect(!_canExecute(r, r.conventionalMultisig), "[R1] the conventional multisig can execute on the DAO");
        _expect(!_canExecute(r, r.pqMultisig), "[R1] the PQ multisig can execute on the DAO");
        _expect(_canExecute(r, r.spp), "[R2] SPP can't execute on the DAO");
        if (r.slowSpp != address(0)) _expect(_canExecute(r, r.slowSpp), "[R9] the slow SPP can't execute on the DAO");
    }

    function _replay(LogEntry[] memory daoLogs) private {
        for (uint256 i = 0; i < daoLogs.length; ++i) {
            bytes32[] memory t = daoLogs[i].topics;
            if (t[0] == IDAO.Granted.selector) {
                (address where, address condition) = abi.decode(daoLogs[i].data, (address, address));
                _live.push(Grant(where, address(uint160(uint256(t[3]))), t[1], condition));
            } else if (t[0] == IDAO.Revoked.selector) {
                address where = abi.decode(daoLogs[i].data, (address));
                _remove(Grant(where, address(uint160(uint256(t[3]))), t[1], address(0)));
            }
        }
    }

    function _remove(Grant memory g) private {
        for (uint256 i = 0; i < _live.length; ++i) {
            if (_same(_live[i], g)) {
                _live[i] = _live[_live.length - 1];
                _live.pop();
                return;
            }
        }
    }

    function _expectedGrants(Record memory r) private pure returns (Grant[] memory g) {
        address dao = r.dao;
        bool hasSlowPath = r.slowSpp != address(0);
        g = new Grant[](hasSlowPath ? 35 : 24);
        g[0] = Grant(dao, dao, Permissions.ROOT, ALLOW_FLAG);
        g[1] = Grant(dao, dao, Permissions.UPGRADE_DAO, ALLOW_FLAG);
        g[2] = Grant(dao, dao, Permissions.SET_TRUSTED_FORWARDER, ALLOW_FLAG);
        g[3] = Grant(dao, dao, Permissions.SET_METADATA, ALLOW_FLAG);
        g[4] = Grant(dao, dao, Permissions.REGISTER_STANDARD_CALLBACK, ALLOW_FLAG);

        g[5] = Grant(dao, r.spp, Permissions.EXECUTE, ALLOW_FLAG);
        g[6] = Grant(r.spp, dao, Permissions.UPDATE_STAGES, ALLOW_FLAG);
        g[7] = Grant(r.spp, dao, Permissions.SET_TRUSTED_FORWARDER, ALLOW_FLAG);
        g[8] = Grant(r.spp, dao, Permissions.SET_TARGET_CONFIG, ALLOW_FLAG);
        g[9] = Grant(r.spp, dao, Permissions.SET_METADATA, ALLOW_FLAG);
        g[10] = Grant(r.sppCondition, dao, Permissions.UPDATE_RULES, ALLOW_FLAG);
        g[11] = Grant(r.spp, ANY_ADDR, Permissions.CREATE_PROPOSAL, r.sppCondition);
        g[12] = Grant(r.spp, ANY_ADDR, Permissions.ADVANCE, ALLOW_FLAG);
        g[13] = Grant(r.spp, ANY_ADDR, Permissions.EXECUTE_PROPOSAL, ALLOW_FLAG);

        for (uint256 i = 0; i < 2; ++i) {
            address body = i == 0 ? r.conventionalMultisig : r.pqMultisig;
            uint256 at = 14 + 5 * i;
            g[at] = Grant(body, dao, Permissions.UPDATE_MULTISIG_SETTINGS, ALLOW_FLAG);
            g[at + 1] = Grant(body, dao, Permissions.SET_TARGET_CONFIG, ALLOW_FLAG);
            g[at + 2] = Grant(body, dao, Permissions.SET_METADATA, ALLOW_FLAG);
            g[at + 3] = Grant(body, r.spp, Permissions.CREATE_PROPOSAL, ALLOW_FLAG);
            g[at + 4] = Grant(body, ANY_ADDR, Permissions.EXECUTE_PROPOSAL, ALLOW_FLAG);
        }
        if (!hasSlowPath) return g;

        address slow = r.slowSpp;
        g[24] = Grant(dao, slow, Permissions.EXECUTE, ALLOW_FLAG);
        g[25] = Grant(slow, dao, Permissions.UPDATE_STAGES, ALLOW_FLAG);
        g[26] = Grant(slow, dao, Permissions.SET_TRUSTED_FORWARDER, ALLOW_FLAG);
        g[27] = Grant(slow, dao, Permissions.SET_TARGET_CONFIG, ALLOW_FLAG);
        g[28] = Grant(slow, dao, Permissions.SET_METADATA, ALLOW_FLAG);
        g[29] = Grant(r.slowSppCondition, dao, Permissions.UPDATE_RULES, ALLOW_FLAG);
        g[30] = Grant(slow, ANY_ADDR, Permissions.CREATE_PROPOSAL, r.slowSppCondition);
        g[31] = Grant(slow, ANY_ADDR, Permissions.ADVANCE, ALLOW_FLAG);
        g[32] = Grant(slow, ANY_ADDR, Permissions.EXECUTE_PROPOSAL, ALLOW_FLAG);
        // It asks the conventional multisig only, and that multisig's members can cancel.
        g[33] = Grant(r.conventionalMultisig, slow, Permissions.CREATE_PROPOSAL, ALLOW_FLAG);
        g[34] = Grant(slow, ANY_ADDR, Permissions.CANCEL, r.conventionalCondition);
    }

    function _requirementOf(Record memory r, Grant memory g) private pure returns (string memory) {
        bool isBody = g.who == r.conventionalMultisig || g.who == r.pqMultisig;
        bool onBody = g.where == r.conventionalMultisig || g.where == r.pqMultisig;
        if (r.slowSpp != address(0) && (g.who == r.slowSpp || g.where == r.slowSpp || g.where == r.slowSppCondition)) {
            return "[R9]";
        }
        if (g.where == r.dao && g.permissionId == Permissions.EXECUTE) return isBody ? "[R1]" : "[R2]";
        if (g.where == r.dao && g.permissionId == Permissions.ROOT) return "[R2]";
        if (onBody && g.permissionId == Permissions.CREATE_PROPOSAL) return "[R3]";
        return "[R7]";
    }

    function _canExecute(Record memory r, address who) private view returns (bool) {
        return IDAO(r.dao).hasPermission(r.dao, who, Permissions.EXECUTE, "");
    }

    // ------------------------------------------------------------ R7: the code is what we think

    function _checkProvenance(Network memory n, Record memory r) private {
        _expect(
            _implementation(r.dao) == IDAOFactory(n.daoFactory).daoBase(),
            "[R7] the DAO isn't running the factory's implementation"
        );
        _checkPlugin(n, r, n.multisig, r.conventionalMultisig, r.conventionalCondition, "conventional multisig");
        _checkPlugin(n, r, n.multisig, r.pqMultisig, r.pqCondition, "PQ multisig");
        _checkPlugin(n, r, n.spp, r.spp, r.sppCondition, "SPP");
        if (r.slowSpp != address(0)) _checkPlugin(n, r, n.spp, r.slowSpp, r.slowSppCondition, "slow SPP");
    }

    /// The setup processor's applied-setup ID commits to the plugin version and its condition.
    function _checkPlugin(
        Network memory n,
        Record memory r,
        PluginSetupRef memory ref,
        address plugin,
        address condition,
        string memory label
    ) private {
        address[] memory helpers = new address[](1);
        helpers[0] = condition;
        (, bytes32 applied) = IPluginSetupProcessor(n.pluginSetupProcessor).states(keccak256(abi.encode(r.dao, plugin)));
        _expect(
            applied == keccak256(abi.encode(ref.versionTag, ref.pluginSetupRepo, keccak256(abi.encode(helpers)))),
            string.concat("[R7] ", label, ": not the expected plugin version or condition")
        );
        address setup = IPluginRepo(ref.pluginSetupRepo).getVersion(ref.versionTag).pluginSetup;
        _expect(
            _implementation(plugin) == IPluginSetup(setup).implementation(),
            string.concat("[R7] ", label, ": unexpected implementation")
        );
    }

    // ------------------------------------------------------------ R2, R4, R5: SPP

    function _checkSpp(Record memory r) private {
        IStagedProposalProcessor spp = IStagedProposalProcessor(r.spp);
        _expect(spp.dao() == r.dao, "[R2] SPP belongs to another DAO");
        TargetConfig memory target = spp.getTargetConfig();
        _expect(
            target.target == r.dao && target.operation == Operation.Call, "[R2] SPP doesn't execute through the DAO"
        );
        _expect(spp.getTrustedForwarder() == address(0), "[R4] SPP has a trusted forwarder that can impersonate bodies");
        _checkRules(r, r.sppCondition, "SPP");

        IStagedProposalProcessor.Stage[] memory stages = spp.getStages(spp.getCurrentConfigIndex());
        _expect(stages.length == 1, "[R4] SPP doesn't have exactly one stage");
        IStagedProposalProcessor.Stage memory s = stages[0];
        _expect(s.approvalThreshold == 2, "[R4] the stage doesn't require two approvals");
        _expect(s.vetoThreshold == 0, "[R4] the stage has a veto threshold");
        bool bodiesMatch = s.bodies.length == 2
            && ((s.bodies[0].addr == r.conventionalMultisig && s.bodies[1].addr == r.pqMultisig)
                || (s.bodies[0].addr == r.pqMultisig && s.bodies[1].addr == r.conventionalMultisig));
        _expect(bodiesMatch, "[R4] the stage's bodies aren't the two multisigs");
        for (uint256 i = 0; i < s.bodies.length; ++i) {
            _expect(!s.bodies[i].isManual, "[R4] a body is manual");
            // The tools sign `reportProposalResult(..., false)`. With another value the IDs wouldn't match.
            _expect(!s.bodies[i].tryAdvance, "[R4] a body advances the stage when it reports");
            _expect(
                s.bodies[i].resultType == IStagedProposalProcessor.ResultType.Approval,
                "[R4] a body vetoes instead of approving"
            );
        }
        _expect(!s.editable, "[R5] the stage is editable");
        _expect(!s.cancelable, "[R5] the stage is cancelable");
        _expect(
            s.minAdvance == r.minAdvance && s.voteDuration == r.voteDuration && s.maxAdvance == r.maxAdvance,
            "[R7] the stage's timing differs from the record"
        );
    }

    function _checkRules(Record memory r, address ruleCondition, string memory label) private {
        IRuledCondition.Rule[] memory rules = IRuledCondition(ruleCondition).getRules();
        // OR(rule 1, rule 2), each requiring one of the multisigs' membership conditions.
        bool ok = rules.length == 3;
        ok = ok && rules[0].id == 203 && rules[0].op == 10 && rules[0].value == (uint240(1) | (uint240(2) << 32));
        for (uint256 i = 1; ok && i < 3; ++i) {
            address condition = i == 1 ? r.conventionalCondition : r.pqCondition;
            ok = rules[i].id == 202 && rules[i].op == 1 && rules[i].value == uint160(condition)
                && rules[i].permissionId == bytes32(0);
        }
        _expect(ok, string.concat("[R7] ", label, "'s proposal creation rules aren't \"members of either multisig\""));
    }

    // ------------------------------------------------------------ R9: the slow path, if the record has one

    /// The slow path executes without the PQ multisig, so it must be exactly the declared one: the
    /// conventional multisig approves, then the proposal waits out the recorded delay, in which any
    /// conventional member can cancel it. That last part is a permission, checked with the others.
    function _checkSlowSpp(Record memory r) private {
        IStagedProposalProcessor spp = IStagedProposalProcessor(r.slowSpp);
        _expect(spp.dao() == r.dao, "[R9] the slow SPP belongs to another DAO");
        TargetConfig memory target = spp.getTargetConfig();
        _expect(
            target.target == r.dao && target.operation == Operation.Call,
            "[R9] the slow SPP doesn't execute through the DAO"
        );
        _expect(spp.getTrustedForwarder() == address(0), "[R9] the slow SPP has a trusted forwarder");
        _checkRules(r, r.slowSppCondition, "the slow SPP");
        _expect(r.slowDelay != 0, "[R9] the record has a slow path without a delay");

        IStagedProposalProcessor.Stage[] memory stages = spp.getStages(spp.getCurrentConfigIndex());
        if (stages.length != 2) return _fail("[R9] the slow SPP doesn't have exactly two stages");

        IStagedProposalProcessor.Stage memory s = stages[0];
        bool approves = s.approvalThreshold == 1 && s.vetoThreshold == 0 && s.bodies.length == 1
            && s.bodies[0].addr == r.conventionalMultisig && !s.bodies[0].isManual && !s.bodies[0].tryAdvance
            && s.bodies[0].resultType == IStagedProposalProcessor.ResultType.Approval;
        _expect(approves, "[R9] the slow path's first stage isn't an approval by the conventional multisig");
        _expect(!s.editable && !s.cancelable, "[R9] the slow path's first stage is editable or cancelable");
        _expect(
            s.minAdvance == r.minAdvance && s.voteDuration == r.voteDuration && s.maxAdvance == r.maxAdvance,
            "[R9] the timing of the slow path's first stage differs from the record"
        );

        s = stages[1];
        _expect(
            s.bodies.length == 0 && s.approvalThreshold == 0 && s.vetoThreshold == 0,
            "[R9] the slow path's delay stage has bodies or thresholds"
        );
        _expect(s.minAdvance == r.slowDelay, "[R9] the slow path's delay differs from the record");
        _expect(
            s.voteDuration == 0 && s.maxAdvance == r.slowDelay + r.maxAdvance,
            "[R9] the timing of the slow path's delay stage differs from the record"
        );
        _expect(s.cancelable, "[R9] proposals can't be canceled during the delay");
        _expect(!s.editable, "[R9] proposals can be edited during the delay");
    }

    // ------------------------------------------------------------ R7, R8: multisigs

    function _checkMultisig(
        Network memory n,
        Record memory r,
        address multisig,
        uint16 minApprovals,
        string memory label
    ) private {
        IMultisig m = IMultisig(multisig);
        _expect(m.dao() == r.dao, string.concat("[R7] ", label, ": belongs to another DAO"));
        TargetConfig memory target = m.getTargetConfig();
        _expect(
            target.target == n.globalExecutor && target.operation == Operation.DelegateCall,
            string.concat("[R7] ", label, ": unexpected target")
        );
        (bool onlyListed, uint16 actual) = m.multisigSettings();
        _expect(onlyListed, string.concat("[R7] ", label, ": anyone counts as a proposer"));
        _expect(actual == minApprovals, string.concat("[R7] ", label, ": threshold differs from the record"));
        _expect(
            actual < m.addresslistLength(),
            string.concat("[R8] ", label, ": needs every member, so one lost key freezes the DAO")
        );
        _expect(
            m.addresslistLength() == r.members.length,
            string.concat("[R7] ", label, ": member count differs from the record")
        );
        for (uint256 i = 0; i < r.members.length; ++i) {
            Member memory member = r.members[i];
            _expect(
                m.isListed(multisig == r.pqMultisig ? member.pqAccount : member.eoa),
                string.concat("[R7] ", label, ": ", member.name, " isn't a member")
            );
        }
    }

    // ------------------------------------------------------------ R6: members nobody can be locked out of

    /// Someone who can forge a member's signatures must not be able to take the account away from the
    /// member. That holds for plain EOAs and for our immutable PQ accounts, but not for Safes or
    /// upgradeable accounts.
    function _checkMembers(Network memory n, Record memory r) private {
        // Both addresses commit to their code: the factory's to this repo's build of the account, and
        // each account's to that factory and its key. Nothing can change an account afterwards, so
        // matching addresses settle its code and key, deployed or not.
        _expect(
            r.pqAccountFactory == PQStack.predict(n.entryPoint).accountFactory && r.pqAccountFactory.code.length > 0,
            "[R6] the PQ account factory isn't this repo's build"
        );

        for (uint256 i = 0; i < r.members.length; ++i) {
            Member memory m = r.members[i];
            _expect(
                m.pqAccount == PQStack.accountAddress(r.pqAccountFactory, m.pqPublicKey),
                string.concat("[R6] ", m.name, ": not an immutable PQ account with the recorded key")
            );
            _checkEoa(m);
            for (uint256 j = 0; j < i; ++j) {
                // Listing a member twice would hide another one from the member count.
                _expect(
                    m.pqPublicKey != r.members[j].pqPublicKey && m.eoa != r.members[j].eoa,
                    string.concat("[R6] ", m.name, " and ", r.members[j].name, " share a key")
                );
            }
        }
    }

    /// A conventional member is a plain EOA: an address with no code that has sent a transaction.
    /// Code means someone other than the key may act for it, and that includes an EIP-7702 delegation.
    /// An address that never sent anything could still become a contract, such as a smart wallet that
    /// isn't deployed yet. One that has can't: contracts can't be created at an address with a nonce.
    /// A member can still delegate later, so this has to be checked again and again.
    function _checkEoa(Member memory m) private {
        bytes memory code = m.eoa.code;
        if (code.length == 23 && bytes3(code) == 0xef0100) {
            _expect(false, string.concat("[R6] ", m.name, ": the conventional member's EOA delegates to code"));
        } else if (code.length != 0) {
            _expect(false, string.concat("[R6] ", m.name, ": the conventional member is a contract, not an EOA"));
        } else {
            _expect(
                vm.getNonce(m.eoa) > 0,
                string.concat("[R6] ", m.name, ": the conventional member's address has never sent a transaction")
            );
        }
    }

    // ------------------------------------------------------------ helpers

    function _implementation(address proxy) private view returns (address) {
        return address(uint160(uint256(vm.load(proxy, ERC1967_IMPLEMENTATION))));
    }

    function _same(Grant memory a, Grant memory b) private pure returns (bool) {
        return a.where == b.where && a.who == b.who && a.permissionId == b.permissionId;
    }

    function _describe(Record memory r, Grant memory g) private pure returns (string memory) {
        string memory s = string.concat(
            _permissionName(g.permissionId), " on ", _addressName(r, g.where), " for ", _addressName(r, g.who)
        );
        return g.condition == ALLOW_FLAG ? s : string.concat(s, " if ", _addressName(r, g.condition));
    }

    function _addressName(Record memory r, address a) private pure returns (string memory) {
        if (a == ANY_ADDR) return "anyone";
        if (a == r.dao) return "the DAO";
        if (a == r.spp) return "SPP";
        if (a == r.conventionalMultisig) return "the conventional multisig";
        if (a == r.pqMultisig) return "the PQ multisig";
        if (a == r.sppCondition) return "SPP's rule condition";
        if (a == r.conventionalCondition) return "being a conventional member";
        if (r.slowSpp != address(0) && a == r.slowSpp) return "the slow SPP";
        if (r.slowSpp != address(0) && a == r.slowSppCondition) return "the slow SPP's rule condition";
        return vm.toString(a);
    }

    function _permissionName(bytes32 id) private pure returns (string memory) {
        if (id == Permissions.ROOT) return "ROOT";
        if (id == Permissions.EXECUTE) return "EXECUTE";
        if (id == Permissions.CREATE_PROPOSAL) return "CREATE_PROPOSAL";
        if (id == Permissions.EXECUTE_PROPOSAL) return "EXECUTE_PROPOSAL";
        if (id == Permissions.UPGRADE_DAO) return "UPGRADE_DAO";
        if (id == Permissions.SET_TRUSTED_FORWARDER) return "SET_TRUSTED_FORWARDER";
        if (id == Permissions.SET_METADATA) return "SET_METADATA";
        if (id == Permissions.REGISTER_STANDARD_CALLBACK) return "REGISTER_STANDARD_CALLBACK";
        if (id == Permissions.SET_TARGET_CONFIG) return "SET_TARGET_CONFIG";
        if (id == Permissions.UPDATE_MULTISIG_SETTINGS) return "UPDATE_MULTISIG_SETTINGS";
        if (id == Permissions.UPDATE_STAGES) return "UPDATE_STAGES";
        if (id == Permissions.ADVANCE) return "ADVANCE";
        if (id == Permissions.UPDATE_RULES) return "UPDATE_RULES";
        if (id == Permissions.CANCEL) return "CANCEL";
        return vm.toString(id);
    }

    function _expect(bool ok, string memory finding) private {
        if (!ok) _fail(finding);
    }

    function _fail(string memory finding) private {
        _findings.push(finding);
    }
}
