// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {GovernanceDeployment} from "../../src/GovernanceDeployment.sol";
import {IDAOFactory, IPluginSetupProcessor} from "../../src/interfaces/IAragon.sol";
import {PQStack} from "./PQStack.sol";
import {Config, Network} from "./Records.sol";

/// @notice Turns a config into onchain contracts. Shared by the deploy script and the tests.
library Deployer {
    /// Call inside a broadcast.
    function deploy(Network memory n, Config memory c)
        internal
        returns (GovernanceDeployment deployment, PQStack.Stack memory stack)
    {
        _validate(c);
        stack = PQStack.deploy(n.entryPoint);
        deployment = new GovernanceDeployment(aragon(n), params(c, stack.accountFactory));
    }

    function aragon(Network memory n) internal pure returns (GovernanceDeployment.Aragon memory) {
        return GovernanceDeployment.Aragon({
            daoFactory: IDAOFactory(n.daoFactory),
            psp: IPluginSetupProcessor(n.pluginSetupProcessor),
            globalExecutor: n.globalExecutor,
            multisig: n.multisig,
            spp: n.spp
        });
    }

    function params(Config memory c, address accountFactory)
        internal
        view
        returns (GovernanceDeployment.Params memory p)
    {
        address[] memory eoas = new address[](c.members.length);
        address[] memory pqAccounts = new address[](c.members.length);
        for (uint256 i = 0; i < c.members.length; ++i) {
            eoas[i] = c.members[i].eoa;
            pqAccounts[i] = PQStack.accountAddress(accountFactory, c.members[i].pqPublicKey);
        }
        p.conventional =
            GovernanceDeployment.BodyParams(eoas, c.conventionalMinApprovals, bytes(c.conventionalMetadata));
        p.pq = GovernanceDeployment.BodyParams(pqAccounts, c.pqMinApprovals, bytes(c.pqMetadata));
        p.minAdvance = c.minAdvance;
        p.voteDuration = c.voteDuration;
        p.maxAdvance = c.maxAdvance;
        p.slowDelay = c.slowDelay;
        p.slowSppMetadata = bytes(c.slowSppMetadata);
        p.daoMetadata = bytes(c.daoMetadata);
        p.sppMetadata = bytes(c.sppMetadata);
    }

    /// Config mistakes the contracts would accept. Duplicates and bad thresholds revert onchain.
    function _validate(Config memory c) private pure {
        for (uint256 i = 0; i < c.members.length; ++i) {
            require(c.members[i].eoa != address(0), string.concat(c.members[i].name, ": eoa is zero"));
        }
    }
}
