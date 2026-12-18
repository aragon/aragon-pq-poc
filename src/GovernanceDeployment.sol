// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import "./interfaces/IAragon.sol";

/// @title GovernanceDeployment
/// @notice Creates a DAO that only acts when two multisigs, one with ECDSA members and one with
///         post-quantum members, both approve.
///
/// Everything happens in the constructor, in one transaction, for two reasons:
///  - OSx creates DAOs and plugins with plain CREATE from shared factories, so their addresses depend
///    on who else used those factories first. Across several transactions, a script would carry
///    addresses from its simulation that may be wrong by the time it is broadcast.
///  - EXECUTE_PERMISSION on the new DAO is held by this contract for the length of the constructor
///    and by nobody afterwards. The deployer's EOA never holds anything.
///
/// A slow path is optional and off unless `slowDelay` is set. It is a second SPP that needs only the
/// conventional multisig, then makes the proposal wait out a delay in which any conventional member can
/// cancel it. With it, ECDSA approvals alone can execute, after the delay. Without it, nothing can
/// execute without the PQ multisig.
///
/// The contract has no functions besides getters. It stays onchain as the record of what was created.
contract GovernanceDeployment {
    struct Aragon {
        IDAOFactory daoFactory;
        IPluginSetupProcessor psp;
        address globalExecutor;
        PluginSetupRef multisig;
        PluginSetupRef spp;
    }

    struct BodyParams {
        address[] members;
        uint16 minApprovals;
        bytes metadata;
    }

    struct Params {
        BodyParams conventional;
        BodyParams pq;
        uint64 minAdvance;
        uint64 voteDuration;
        uint64 maxAdvance;
        /// Zero for no slow path. Otherwise how long a slow proposal waits after its approval, in seconds.
        uint64 slowDelay;
        bytes daoMetadata;
        bytes sppMetadata;
        bytes slowSppMetadata;
    }

    struct Prepared {
        PluginSetupRef ref;
        address plugin;
        PreparedSetupData data;
    }

    // RuledCondition encoding
    uint8 private constant CONDITION_RULE_ID = 202;
    uint8 private constant LOGIC_OP_RULE_ID = 203;
    uint8 private constant OP_EQ = 1;
    uint8 private constant OP_OR = 10;

    IDAO public immutable dao;
    address public immutable conventionalMultisig;
    address public immutable pqMultisig;
    address public immutable spp;
    /// @notice The multisigs' ListedCheckConditions and SPP's rule condition, as created by their setups.
    address public immutable conventionalCondition;
    address public immutable pqCondition;
    address public immutable sppCondition;
    /// @notice The slow path's SPP and its rule condition. Zero if there is no slow path.
    address public immutable slowSpp;
    address public immutable slowSppCondition;

    /// @dev One member's lost key must not be able to freeze the DAO.
    error ThresholdNotBelowMemberCount(uint256 minApprovals, uint256 members);
    error BodiesDifferInSize(uint256 conventional, uint256 pq);

    constructor(Aragon memory aragon, Params memory params) {
        _requireSane(params);

        IDAO dao_ = _createDao(aragon.daoFactory, params.daoMetadata);

        bool hasSlowPath = params.slowDelay != 0;
        Prepared[] memory plugins = new Prepared[](hasSlowPath ? 4 : 3);
        plugins[0] = _prepareMultisig(aragon, dao_, params.conventional);
        plugins[1] = _prepareMultisig(aragon, dao_, params.pq);
        address[2] memory conditions = [plugins[0].data.helpers[0], plugins[1].data.helpers[0]];
        plugins[2] = _prepareSpp(
            aragon, dao_, params.sppMetadata, _stages(params, plugins[0].plugin, plugins[1].plugin), conditions
        );
        if (hasSlowPath) {
            plugins[3] =
                _prepareSpp(aragon, dao_, params.slowSppMetadata, _slowStages(params, plugins[0].plugin), conditions);
        }

        dao_.execute(bytes32(0), _setupActions(aragon.psp, dao_, plugins), 0);

        dao = dao_;
        conventionalMultisig = plugins[0].plugin;
        pqMultisig = plugins[1].plugin;
        spp = plugins[2].plugin;
        conventionalCondition = plugins[0].data.helpers[0];
        pqCondition = plugins[1].data.helpers[0];
        sppCondition = plugins[2].data.helpers[0];
        if (hasSlowPath) {
            slowSpp = plugins[3].plugin;
            slowSppCondition = plugins[3].data.helpers[0];
        }
    }

    function _requireSane(Params memory params) private pure {
        uint256 members = params.conventional.members.length;
        require(members == params.pq.members.length, BodiesDifferInSize(members, params.pq.members.length));
        require(
            params.conventional.minApprovals < members,
            ThresholdNotBelowMemberCount(params.conventional.minApprovals, members)
        );
        require(params.pq.minApprovals < members, ThresholdNotBelowMemberCount(params.pq.minApprovals, members));
    }

    /// With no plugins, the factory grants EXECUTE_PERMISSION on the DAO to its caller: this contract.
    function _createDao(IDAOFactory factory, bytes memory metadata) private returns (IDAO created) {
        (created,) = factory.createDao(
            IDAOFactory.DAOSettings({trustedForwarder: address(0), daoURI: "", subdomain: "", metadata: metadata}),
            new IDAOFactory.PluginSettings[](0)
        );
    }

    function _prepare(Aragon memory aragon, IDAO dao_, PluginSetupRef memory ref, bytes memory data)
        private
        returns (Prepared memory p)
    {
        p.ref = ref;
        (p.plugin, p.data) = aragon.psp
            .prepareInstallation(
                address(dao_), IPluginSetupProcessor.PrepareInstallationParams({pluginSetupRef: ref, data: data})
            );
    }

    /// The multisig runs its proposals by DELEGATECALL into the stateless GlobalExecutor, so a report
    /// to SPP arrives with the multisig as msg.sender rather than the DAO.
    function _prepareMultisig(Aragon memory aragon, IDAO dao_, BodyParams memory body)
        private
        returns (Prepared memory)
    {
        return _prepare(
            aragon,
            dao_,
            aragon.multisig,
            abi.encode(
                body.members,
                IMultisig.MultisigSettings({onlyListed: true, minApprovals: body.minApprovals}),
                TargetConfig({target: aragon.globalExecutor, operation: Operation.DelegateCall}),
                body.metadata
            )
        );
    }

    function _prepareSpp(
        Aragon memory aragon,
        IDAO dao_,
        bytes memory metadata,
        IStagedProposalProcessor.Stage[] memory stages,
        address[2] memory conditions
    ) private returns (Prepared memory) {
        return _prepare(
            aragon,
            dao_,
            aragon.spp,
            abi.encode(
                metadata,
                stages,
                creationRules(conditions[0], conditions[1]),
                TargetConfig({target: address(dao_), operation: Operation.Call})
            )
        );
    }

    /// One stage that both multisigs must approve.
    function _stages(Params memory params, address conventional, address pq)
        private
        pure
        returns (IStagedProposalProcessor.Stage[] memory stages)
    {
        stages = new IStagedProposalProcessor.Stage[](1);
        stages[0] = _approvalStage(params, 2);
        stages[0].bodies[0] = _body(conventional);
        stages[0].bodies[1] = _body(pq);
    }

    /// The conventional multisig approves, then the proposal waits. The second stage has no bodies, so
    /// nothing is left to approve: it passes when the delay is over, unless the proposal is canceled.
    /// The delay starts when someone advances the approved proposal, not at the last approval.
    function _slowStages(Params memory params, address conventional)
        private
        pure
        returns (IStagedProposalProcessor.Stage[] memory stages)
    {
        stages = new IStagedProposalProcessor.Stage[](2);
        stages[0] = _approvalStage(params, 1);
        stages[0].bodies[0] = _body(conventional);
        stages[1] = IStagedProposalProcessor.Stage({
            bodies: new IStagedProposalProcessor.Body[](0),
            maxAdvance: params.slowDelay + params.maxAdvance,
            minAdvance: params.slowDelay,
            voteDuration: 0,
            approvalThreshold: 0,
            vetoThreshold: 0,
            cancelable: true,
            editable: false
        });
    }

    function _approvalStage(Params memory params, uint16 bodies)
        private
        pure
        returns (IStagedProposalProcessor.Stage memory)
    {
        return IStagedProposalProcessor.Stage({
            bodies: new IStagedProposalProcessor.Body[](bodies),
            maxAdvance: params.maxAdvance,
            minAdvance: params.minAdvance,
            voteDuration: params.voteDuration,
            approvalThreshold: bodies,
            vetoThreshold: 0,
            cancelable: false,
            editable: false
        });
    }

    function _body(address multisig) private pure returns (IStagedProposalProcessor.Body memory) {
        return IStagedProposalProcessor.Body({
            addr: multisig, isManual: false, tryAdvance: false, resultType: IStagedProposalProcessor.ResultType.Approval
        });
    }

    /// @notice Who may create proposals in SPP: members of either multisig.
    function creationRules(address conventionalCondition_, address pqCondition_)
        public
        pure
        returns (IRuledCondition.Rule[] memory rules)
    {
        rules = new IRuledCondition.Rule[](3);
        // Evaluation starts at index 0: OR(rule 1, rule 2)
        rules[0] = IRuledCondition.Rule({
            id: LOGIC_OP_RULE_ID, op: OP_OR, value: uint240(1) | (uint240(2) << 32), permissionId: bytes32(0)
        });
        rules[1] = _conditionRule(conventionalCondition_);
        rules[2] = _conditionRule(pqCondition_);
    }

    function _conditionRule(address condition) private pure returns (IRuledCondition.Rule memory) {
        return IRuledCondition.Rule({
            id: CONDITION_RULE_ID, op: OP_EQ, value: uint240(uint160(condition)), permissionId: bytes32(0)
        });
    }

    /// The calls the DAO makes to install the plugins and then close every path around SPP.
    function _setupActions(IPluginSetupProcessor psp, IDAO dao_, Prepared[] memory plugins)
        private
        view
        returns (Action[] memory actions)
    {
        uint256 n = plugins.length;
        actions = new Action[](n + 3);
        actions[0] = _call(address(dao_), abi.encodeCall(IDAO.grant, (address(dao_), address(psp), Permissions.ROOT)));
        for (uint256 i = 0; i < n; ++i) {
            actions[1 + i] = _call(
                address(psp),
                abi.encodeCall(
                    IPluginSetupProcessor.applyInstallation,
                    (
                        address(dao_),
                        IPluginSetupProcessor.ApplyInstallationParams({
                            pluginSetupRef: plugins[i].ref,
                            plugin: plugins[i].plugin,
                            permissions: plugins[i].data.permissions,
                            helpersHash: keccak256(abi.encode(plugins[i].data.helpers))
                        })
                    )
                )
            );
        }
        actions[n + 1] =
            _call(address(dao_), abi.encodeCall(IDAO.revoke, (address(dao_), address(psp), Permissions.ROOT)));
        actions[n + 2] = _call(
            address(dao_), abi.encodeCall(IDAO.applyMultiTargetPermissions, (_hardening(address(dao_), plugins)))
        );
    }

    function _hardening(address dao_, Prepared[] memory plugins)
        private
        view
        returns (MultiTargetPermission[] memory p)
    {
        (address conventional, address pq, address spp_) = (plugins[0].plugin, plugins[1].plugin, plugins[2].plugin);
        bool hasSlowPath = plugins.length == 4;
        p = new MultiTargetPermission[](hasSlowPath ? 9 : 7);
        // The standard multisig setup lets the multisig execute on the DAO, bypassing SPP.
        p[0] = _permission(PermissionOp.Revoke, dao_, conventional, Permissions.EXECUTE);
        p[1] = _permission(PermissionOp.Revoke, dao_, pq, Permissions.EXECUTE);
        // It also lets members create proposals directly. Only SPP should.
        p[2] = _permission(PermissionOp.Revoke, conventional, ANY_ADDR, Permissions.CREATE_PROPOSAL);
        p[3] = _permission(PermissionOp.Revoke, pq, ANY_ADDR, Permissions.CREATE_PROPOSAL);
        p[4] = _permission(PermissionOp.Grant, conventional, spp_, Permissions.CREATE_PROPOSAL);
        p[5] = _permission(PermissionOp.Grant, pq, spp_, Permissions.CREATE_PROPOSAL);
        if (hasSlowPath) {
            address slow = plugins[3].plugin;
            // The slow path asks the conventional multisig only.
            p[6] = _permission(PermissionOp.Grant, conventional, slow, Permissions.CREATE_PROPOSAL);
            // Whoever is a conventional member at the time can cancel a waiting proposal. The multisig's
            // own condition decides that, so member changes need no extra step.
            p[7] = MultiTargetPermission({
                operation: PermissionOp.GrantWithCondition,
                where: slow,
                who: ANY_ADDR,
                condition: plugins[0].data.helpers[0],
                permissionId: Permissions.CANCEL
            });
        }
        // Last: this contract's own access.
        p[p.length - 1] = _permission(PermissionOp.Revoke, dao_, address(this), Permissions.EXECUTE);
    }

    function _permission(PermissionOp op, address where, address who, bytes32 id)
        private
        pure
        returns (MultiTargetPermission memory)
    {
        return MultiTargetPermission({operation: op, where: where, who: who, condition: address(0), permissionId: id});
    }

    function _call(address to, bytes memory data) private pure returns (Action memory) {
        return Action({to: to, value: 0, data: data});
    }
}
