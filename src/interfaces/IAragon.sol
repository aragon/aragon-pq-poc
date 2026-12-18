// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// Hand-written subset of the Aragon OSx 1.4, Multisig 1.3 and SPP 1.3 interfaces.
/// Struct layouts must match the deployed contracts exactly: they are ABI-encoded and hashed.

struct Action {
    address to;
    uint256 value;
    bytes data;
}

enum Operation {
    Call,
    DelegateCall
}

struct TargetConfig {
    address target;
    Operation operation;
}

// ---------------------------------------------------------------- permissions

enum PermissionOp {
    Grant,
    Revoke,
    GrantWithCondition
}

struct MultiTargetPermission {
    PermissionOp operation;
    address where;
    address who;
    address condition;
    bytes32 permissionId;
}

interface IPermissionCondition {
    function isGranted(address where, address who, bytes32 permissionId, bytes calldata data)
        external
        view
        returns (bool);
}

interface IDAO {
    event Granted(
        bytes32 indexed permissionId, address indexed here, address where, address indexed who, address condition
    );
    event Revoked(bytes32 indexed permissionId, address indexed here, address where, address indexed who);

    error Unauthorized(address where, address who, bytes32 permissionId);
    /// @dev Raised by plugins when the DAO says no.
    error DaoUnauthorized(address dao, address where, address who, bytes32 permissionId);

    function execute(bytes32 callId, Action[] calldata actions, uint256 allowFailureMap)
        external
        returns (bytes[] memory execResults, uint256 failureMap);
    function grant(address where, address who, bytes32 permissionId) external;
    function revoke(address where, address who, bytes32 permissionId) external;
    function applyMultiTargetPermissions(MultiTargetPermission[] calldata items) external;
    function hasPermission(address where, address who, bytes32 permissionId, bytes calldata data)
        external
        view
        returns (bool);
}

/// @dev A condition value of ALLOW_FLAG in a `Granted` event means "no condition".
address constant ALLOW_FLAG = address(2);
/// @dev As `who`, matches every caller.
address constant ANY_ADDR = address(type(uint160).max);

// ---------------------------------------------------------------- framework

struct Tag {
    uint8 release;
    uint16 build;
}

struct PluginSetupRef {
    Tag versionTag;
    address pluginSetupRepo;
}

struct PreparedSetupData {
    address[] helpers;
    MultiTargetPermission[] permissions;
}

interface IDAOFactory {
    struct DAOSettings {
        address trustedForwarder;
        string daoURI;
        string subdomain;
        bytes metadata;
    }

    struct PluginSettings {
        PluginSetupRef pluginSetupRef;
        bytes data;
    }

    struct InstalledPlugin {
        address plugin;
        PreparedSetupData preparedSetupData;
    }

    function daoBase() external view returns (address);
    function createDao(DAOSettings calldata daoSettings, PluginSettings[] calldata pluginSettings)
        external
        returns (IDAO createdDao, InstalledPlugin[] memory installedPlugins);
}

interface IPluginSetupProcessor {
    struct PrepareInstallationParams {
        PluginSetupRef pluginSetupRef;
        bytes data;
    }

    struct ApplyInstallationParams {
        PluginSetupRef pluginSetupRef;
        address plugin;
        MultiTargetPermission[] permissions;
        bytes32 helpersHash;
    }

    function prepareInstallation(address dao, PrepareInstallationParams calldata params)
        external
        returns (address plugin, PreparedSetupData memory preparedSetupData);
    function applyInstallation(address dao, ApplyInstallationParams calldata params) external;
    function states(bytes32 pluginInstallationId)
        external
        view
        returns (uint256 blockNumber, bytes32 currentAppliedSetupId);
}

interface IPluginRepo {
    struct Version {
        Tag tag;
        address pluginSetup;
        bytes buildMetadata;
    }

    function getVersion(Tag calldata tag) external view returns (Version memory);
}

interface IPluginSetup {
    function implementation() external view returns (address);
}

// ---------------------------------------------------------------- plugins

interface IMultisig {
    struct MultisigSettings {
        bool onlyListed;
        uint16 minApprovals;
    }

    struct ProposalParameters {
        uint16 minApprovals;
        uint64 snapshotBlock;
        uint64 startDate;
        uint64 endDate;
    }

    error ApprovalCastForbidden(uint256 proposalId, address sender);

    function createProposal(
        bytes calldata metadata,
        Action[] calldata actions,
        uint64 startDate,
        uint64 endDate,
        bytes memory data
    ) external returns (uint256 proposalId);
    function approve(uint256 proposalId, bool tryExecution) external;
    function execute(uint256 proposalId) external;
    function hasSucceeded(uint256 proposalId) external view returns (bool);
    function hasApproved(uint256 proposalId, address account) external view returns (bool);
    function getProposal(uint256 proposalId)
        external
        view
        returns (
            bool executed,
            uint16 approvals,
            ProposalParameters memory parameters,
            Action[] memory actions,
            uint256 allowFailureMap,
            TargetConfig memory targetConfig
        );
    function addAddresses(address[] calldata members) external;
    function removeAddresses(address[] calldata members) external;
    function updateMultisigSettings(MultisigSettings calldata settings) external;
    function multisigSettings() external view returns (bool onlyListed, uint16 minApprovals);
    function isListed(address account) external view returns (bool);
    function addresslistLength() external view returns (uint256);
    function getTargetConfig() external view returns (TargetConfig memory);
    function dao() external view returns (address);
}

interface IStagedProposalProcessor {
    enum ResultType {
        None,
        Approval,
        Veto
    }

    enum ProposalState {
        Active,
        Canceled,
        Executed,
        Advanceable,
        Expired
    }

    struct Body {
        address addr;
        bool isManual;
        bool tryAdvance;
        ResultType resultType;
    }

    struct Stage {
        Body[] bodies;
        uint64 maxAdvance;
        uint64 minAdvance;
        uint64 voteDuration;
        uint16 approvalThreshold;
        uint16 vetoThreshold;
        bool cancelable;
        bool editable;
    }

    error ProposalExecutionForbidden(uint256 proposalId);
    error ProposalCanNotBeEdited(uint256 proposalId, uint16 stageId);
    error ProposalCanNotBeCancelled(uint256 proposalId, uint16 stageId);
    error SubProposalCreationFailed(address body, bytes reason);

    function createProposal(
        bytes memory metadata,
        Action[] memory actions,
        uint128 allowFailureMap,
        uint64 startDate,
        bytes[][] memory proposalParams
    ) external returns (uint256 proposalId);
    function execute(uint256 proposalId) external;
    function advanceProposal(uint256 proposalId) external;
    function edit(uint256 proposalId, bytes calldata metadata, Action[] calldata actions) external;
    function cancel(uint256 proposalId) external;
    function reportProposalResult(uint256 proposalId, uint16 stageId, ResultType resultType, bool tryAdvance) external;
    function updateStages(Stage[] calldata stages) external;
    function state(uint256 proposalId) external view returns (ProposalState);
    function canExecute(uint256 proposalId) external view returns (bool);
    function getBodyProposalId(uint256 proposalId, uint16 stageId, address body) external view returns (uint256);
    function getCurrentConfigIndex() external view returns (uint16);
    function getStages(uint256 index) external view returns (Stage[] memory);
    function getTrustedForwarder() external view returns (address);
    function getTargetConfig() external view returns (TargetConfig memory);
    function dao() external view returns (address);
}

/// @dev SPP's proposal-creation condition. See OSx `RuledCondition`.
interface IRuledCondition {
    struct Rule {
        uint8 id;
        uint8 op;
        uint240 value;
        bytes32 permissionId;
    }

    function getRules() external view returns (Rule[] memory);
    function updateRules(Rule[] calldata rules) external;
}

// ---------------------------------------------------------------- permission IDs

library Permissions {
    bytes32 internal constant ROOT = keccak256("ROOT_PERMISSION");
    bytes32 internal constant EXECUTE = keccak256("EXECUTE_PERMISSION");
    bytes32 internal constant UPGRADE_DAO = keccak256("UPGRADE_DAO_PERMISSION");
    bytes32 internal constant SET_TRUSTED_FORWARDER = keccak256("SET_TRUSTED_FORWARDER_PERMISSION");
    bytes32 internal constant SET_METADATA = keccak256("SET_METADATA_PERMISSION");
    bytes32 internal constant REGISTER_STANDARD_CALLBACK = keccak256("REGISTER_STANDARD_CALLBACK_PERMISSION");
    bytes32 internal constant SET_TARGET_CONFIG = keccak256("SET_TARGET_CONFIG_PERMISSION");
    bytes32 internal constant CREATE_PROPOSAL = keccak256("CREATE_PROPOSAL_PERMISSION");
    bytes32 internal constant EXECUTE_PROPOSAL = keccak256("EXECUTE_PROPOSAL_PERMISSION");
    bytes32 internal constant UPDATE_MULTISIG_SETTINGS = keccak256("UPDATE_MULTISIG_SETTINGS_PERMISSION");
    bytes32 internal constant UPDATE_STAGES = keccak256("UPDATE_STAGES_PERMISSION");
    bytes32 internal constant ADVANCE = keccak256("ADVANCE_PERMISSION");
    bytes32 internal constant UPDATE_RULES = keccak256("UPDATE_RULES_PERMISSION");
    bytes32 internal constant CANCEL = keccak256("CANCEL_PERMISSION");
}
