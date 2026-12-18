// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Vm} from "forge-std/Vm.sol";
import {GovernanceDeployment} from "../../src/GovernanceDeployment.sol";
import {PQStack} from "./PQStack.sol";
import {Tag, PluginSetupRef} from "../../src/interfaces/IAragon.sol";

/// Addresses the setup relies on but doesn't deploy. From config/networks/<chainid>.json.
struct Network {
    address daoFactory;
    address pluginSetupProcessor;
    address globalExecutor;
    PluginSetupRef multisig;
    PluginSetupRef spp;
    address entryPoint;
}

struct ConfigMember {
    string name;
    address eoa;
    bytes32 pqPublicKey;
}

/// What the operator asks for. See config/example.json.
struct Config {
    ConfigMember[] members;
    uint16 conventionalMinApprovals;
    uint16 pqMinApprovals;
    uint64 minAdvance;
    uint64 voteDuration;
    uint64 maxAdvance;
    /// Zero, or `slowPath.delay` left out, for no slow path.
    uint64 slowDelay;
    string daoMetadata;
    string conventionalMetadata;
    string pqMetadata;
    string sppMetadata;
    string slowSppMetadata;
}

struct Member {
    string name;
    address eoa;
    address pqAccount;
    /// The account address commits to this key. A member with a new key has a new account.
    bytes32 pqPublicKey;
}

/// The expected state of a live setup, as written to deployments/. The check script compares the
/// chain against it, so it must be updated when governance changes members or thresholds.
struct Record {
    uint256 chainId;
    uint256 deployBlock;
    address deployment;
    address dao;
    address conventionalMultisig;
    address pqMultisig;
    address spp;
    address conventionalCondition;
    address pqCondition;
    address sppCondition;
    address pqAccountFactory;
    uint16 conventionalMinApprovals;
    uint16 pqMinApprovals;
    uint64 minAdvance;
    uint64 voteDuration;
    uint64 maxAdvance;
    /// The slow path, which needs no PQ approval. All zero if the setup has none.
    address slowSpp;
    address slowSppCondition;
    uint64 slowDelay;
    Member[] members;
}

library Records {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    // ------------------------------------------------------------ inputs

    function loadNetwork() internal view returns (Network memory n) {
        string memory path = string.concat("config/networks/", vm.toString(block.chainid), ".json");
        require(vm.isFile(path), string.concat("no network config at ", path));
        string memory json = vm.readFile(path);
        n.daoFactory = vm.parseJsonAddress(json, ".daoFactory");
        n.pluginSetupProcessor = vm.parseJsonAddress(json, ".pluginSetupProcessor");
        n.globalExecutor = vm.parseJsonAddress(json, ".globalExecutor");
        n.multisig = PluginSetupRef({
            versionTag: Tag(_u8(json, ".multisigRelease"), _u16(json, ".multisigBuild")),
            pluginSetupRepo: vm.parseJsonAddress(json, ".multisigRepo")
        });
        n.spp = PluginSetupRef({
            versionTag: Tag(_u8(json, ".sppRelease"), _u16(json, ".sppBuild")),
            pluginSetupRepo: vm.parseJsonAddress(json, ".sppRepo")
        });
        n.entryPoint = vm.parseJsonAddress(json, ".entryPoint");
    }

    function loadConfig(string memory path) internal view returns (Config memory c) {
        string memory json = vm.readFile(path);
        c.conventionalMinApprovals = _u16(json, ".conventionalMinApprovals");
        c.pqMinApprovals = _u16(json, ".pqMinApprovals");
        c.minAdvance = _u64(json, ".minAdvance");
        c.voteDuration = _u64(json, ".voteDuration");
        c.maxAdvance = _u64(json, ".maxAdvance");
        c.daoMetadata = vm.parseJsonString(json, ".metadata.dao");
        c.conventionalMetadata = vm.parseJsonString(json, ".metadata.conventional");
        c.pqMetadata = vm.parseJsonString(json, ".metadata.pq");
        c.sppMetadata = vm.parseJsonString(json, ".metadata.spp");
        if (vm.keyExistsJson(json, ".slowPath")) {
            c.slowDelay = _u64(json, ".slowPath.delay");
            require(c.slowDelay != 0, ".slowPath.delay is zero");
            c.slowSppMetadata = vm.parseJsonString(json, ".slowPath.metadata");
        }
        c.members = new ConfigMember[](_memberCount(json));
        for (uint256 i = 0; i < c.members.length; ++i) {
            string memory at = _memberPath(i);
            c.members[i] = ConfigMember({
                name: vm.parseJsonString(json, string.concat(at, ".name")),
                eoa: vm.parseJsonAddress(json, string.concat(at, ".eoa")),
                pqPublicKey: vm.parseJsonBytes32(json, string.concat(at, ".pqPublicKey"))
            });
        }
    }

    // ------------------------------------------------------------ deployment record

    /// Builds the record from the chain, not from a simulation.
    function build(GovernanceDeployment d, uint256 deployBlock, address accountFactory, Config memory c)
        internal
        view
        returns (Record memory r)
    {
        r.chainId = block.chainid;
        r.deployBlock = deployBlock;
        r.deployment = address(d);
        r.dao = address(d.dao());
        r.conventionalMultisig = d.conventionalMultisig();
        r.pqMultisig = d.pqMultisig();
        r.spp = d.spp();
        r.conventionalCondition = d.conventionalCondition();
        r.pqCondition = d.pqCondition();
        r.sppCondition = d.sppCondition();
        r.pqAccountFactory = accountFactory;
        r.conventionalMinApprovals = c.conventionalMinApprovals;
        r.pqMinApprovals = c.pqMinApprovals;
        r.minAdvance = c.minAdvance;
        r.voteDuration = c.voteDuration;
        r.maxAdvance = c.maxAdvance;
        r.slowSpp = d.slowSpp();
        r.slowSppCondition = d.slowSppCondition();
        r.slowDelay = c.slowDelay;
        r.members = new Member[](c.members.length);
        for (uint256 i = 0; i < c.members.length; ++i) {
            ConfigMember memory m = c.members[i];
            r.members[i] = Member({
                name: m.name,
                eoa: m.eoa,
                pqAccount: PQStack.accountAddress(accountFactory, m.pqPublicKey),
                pqPublicKey: m.pqPublicKey
            });
        }
    }

    function save(Record memory r, string memory path) internal {
        string memory o = "record";
        vm.serializeUint(o, "chainId", r.chainId);
        vm.serializeUint(o, "deployBlock", r.deployBlock);
        vm.serializeAddress(o, "deployment", r.deployment);
        vm.serializeAddress(o, "dao", r.dao);
        vm.serializeAddress(o, "conventionalMultisig", r.conventionalMultisig);
        vm.serializeAddress(o, "pqMultisig", r.pqMultisig);
        vm.serializeAddress(o, "spp", r.spp);
        vm.serializeAddress(o, "conventionalCondition", r.conventionalCondition);
        vm.serializeAddress(o, "pqCondition", r.pqCondition);
        vm.serializeAddress(o, "sppCondition", r.sppCondition);
        vm.serializeAddress(o, "pqAccountFactory", r.pqAccountFactory);
        vm.serializeUint(o, "conventionalMinApprovals", r.conventionalMinApprovals);
        vm.serializeUint(o, "pqMinApprovals", r.pqMinApprovals);
        vm.serializeUint(o, "minAdvance", r.minAdvance);
        vm.serializeUint(o, "voteDuration", r.voteDuration);
        vm.serializeUint(o, "maxAdvance", r.maxAdvance);
        if (r.slowSpp != address(0)) {
            vm.serializeAddress(o, "slowSpp", r.slowSpp);
            vm.serializeAddress(o, "slowSppCondition", r.slowSppCondition);
            vm.serializeUint(o, "slowDelay", r.slowDelay);
        }
        string[] memory members = new string[](r.members.length);
        for (uint256 i = 0; i < r.members.length; ++i) {
            string memory m = string.concat("member", vm.toString(i));
            vm.serializeString(m, "name", r.members[i].name);
            vm.serializeAddress(m, "eoa", r.members[i].eoa);
            vm.serializeAddress(m, "pqAccount", r.members[i].pqAccount);
            members[i] = vm.serializeBytes32(m, "pqPublicKey", r.members[i].pqPublicKey);
        }
        vm.writeJson(vm.serializeString(o, "members", members), path);
    }

    function load(string memory path) internal view returns (Record memory r) {
        string memory json = vm.readFile(path);
        r.chainId = vm.parseJsonUint(json, ".chainId");
        r.deployBlock = vm.parseJsonUint(json, ".deployBlock");
        r.deployment = vm.parseJsonAddress(json, ".deployment");
        r.dao = vm.parseJsonAddress(json, ".dao");
        r.conventionalMultisig = vm.parseJsonAddress(json, ".conventionalMultisig");
        r.pqMultisig = vm.parseJsonAddress(json, ".pqMultisig");
        r.spp = vm.parseJsonAddress(json, ".spp");
        r.conventionalCondition = vm.parseJsonAddress(json, ".conventionalCondition");
        r.pqCondition = vm.parseJsonAddress(json, ".pqCondition");
        r.sppCondition = vm.parseJsonAddress(json, ".sppCondition");
        r.pqAccountFactory = vm.parseJsonAddress(json, ".pqAccountFactory");
        r.conventionalMinApprovals = _u16(json, ".conventionalMinApprovals");
        r.pqMinApprovals = _u16(json, ".pqMinApprovals");
        r.minAdvance = _u64(json, ".minAdvance");
        r.voteDuration = _u64(json, ".voteDuration");
        r.maxAdvance = _u64(json, ".maxAdvance");
        if (vm.keyExistsJson(json, ".slowSpp")) {
            r.slowSpp = vm.parseJsonAddress(json, ".slowSpp");
            r.slowSppCondition = vm.parseJsonAddress(json, ".slowSppCondition");
            r.slowDelay = _u64(json, ".slowDelay");
        }
        r.members = new Member[](_memberCount(json));
        for (uint256 i = 0; i < r.members.length; ++i) {
            string memory at = _memberPath(i);
            r.members[i] = Member({
                name: vm.parseJsonString(json, string.concat(at, ".name")),
                eoa: vm.parseJsonAddress(json, string.concat(at, ".eoa")),
                pqAccount: vm.parseJsonAddress(json, string.concat(at, ".pqAccount")),
                pqPublicKey: vm.parseJsonBytes32(json, string.concat(at, ".pqPublicKey"))
            });
        }
    }

    // ------------------------------------------------------------ JSON helpers

    function _memberPath(uint256 i) private pure returns (string memory) {
        return string.concat(".members[", vm.toString(i), "]");
    }

    function _memberCount(string memory json) private view returns (uint256 n) {
        while (vm.keyExistsJson(json, _memberPath(n))) ++n;
    }

    function _u8(string memory json, string memory key) private pure returns (uint8) {
        return uint8(_bounded(json, key, type(uint8).max));
    }

    function _u16(string memory json, string memory key) private pure returns (uint16) {
        return uint16(_bounded(json, key, type(uint16).max));
    }

    function _u64(string memory json, string memory key) private pure returns (uint64) {
        return uint64(_bounded(json, key, type(uint64).max));
    }

    function _bounded(string memory json, string memory key, uint256 max) private pure returns (uint256 v) {
        v = vm.parseJsonUint(json, key);
        require(v <= max, string.concat(key, " is too large"));
    }
}
