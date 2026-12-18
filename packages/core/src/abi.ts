/** The parts of Aragon OSx 1.4, Multisig 1.3, SPP 1.3 and ERC-4337 EntryPoint v0.9 that we use. */
import { parseAbi } from 'viem'

const ACTION = 'struct Action { address to; uint256 value; bytes data; }'
const TARGET = 'struct TargetConfig { address target; uint8 operation; }'
const PROPOSAL_CREATED =
  'event ProposalCreated(uint256 indexed proposalId, address indexed creator, uint64 startDate, uint64 endDate, bytes metadata, Action[] actions, uint256 allowFailureMap)'

export const daoAbi = parseAbi([
  ACTION,
  'struct MultiTargetPermission { uint8 operation; address where; address who; address condition; bytes32 permissionId; }',
  'function execute(bytes32 callId, Action[] actions, uint256 allowFailureMap) returns (bytes[] execResults, uint256 failureMap)',
  'function grant(address where, address who, bytes32 permissionId)',
  'function grantWithCondition(address where, address who, bytes32 permissionId, address condition)',
  'function revoke(address where, address who, bytes32 permissionId)',
  'function applyMultiTargetPermissions(MultiTargetPermission[] items)',
  'function upgradeTo(address newImplementation)',
  'function upgradeToAndCall(address newImplementation, bytes data)',
  'event Executed(address indexed actor, bytes32 callId, Action[] actions, uint256 allowFailureMap, uint256 failureMap, bytes[] execResults)',
  'error Unauthorized(address where, address who, bytes32 permissionId)',
  'error ActionFailed(uint256 index)',
  'error InsufficientGas()',
])

export const multisigAbi = parseAbi([
  ACTION,
  TARGET,
  'struct MultisigSettings { bool onlyListed; uint16 minApprovals; }',
  'struct ProposalParameters { uint16 minApprovals; uint64 snapshotBlock; uint64 startDate; uint64 endDate; }',
  'function approve(uint256 proposalId, bool tryExecution)',
  'function canApprove(uint256 proposalId, address account) view returns (bool)',
  'function hasApproved(uint256 proposalId, address account) view returns (bool)',
  'function getProposal(uint256 proposalId) view returns (bool executed, uint16 approvals, ProposalParameters parameters, Action[] actions, uint256 allowFailureMap, TargetConfig targetConfig)',
  'function addAddresses(address[] members)',
  'function removeAddresses(address[] members)',
  'function updateMultisigSettings(MultisigSettings settings)',
  'function multisigSettings() view returns (bool onlyListed, uint16 minApprovals)',
  'function isListed(address account) view returns (bool)',
  'function addresslistLength() view returns (uint256)',
  'error ApprovalCastForbidden(uint256 proposalId, address sender)',
  'error ProposalCreationForbidden(address sender)',
  'error MinApprovalsOutOfBounds(uint16 limit, uint16 actual)',
  'error InvalidAddresslistUpdate(address member)',
])

export const sppAbi = parseAbi([
  ACTION,
  TARGET,
  'struct Body { address addr; bool isManual; bool tryAdvance; uint8 resultType; }',
  'struct Stage { Body[] bodies; uint64 maxAdvance; uint64 minAdvance; uint64 voteDuration; uint16 approvalThreshold; uint16 vetoThreshold; bool cancelable; bool editable; }',
  'struct Proposal { uint128 allowFailureMap; uint64 lastStageTransition; uint16 currentStage; uint16 stageConfigIndex; bool executed; bool canceled; address creator; Action[] actions; TargetConfig targetConfig; }',
  'function createProposal(bytes metadata, Action[] actions, uint128 allowFailureMap, uint64 startDate, bytes[][] proposalParams) returns (uint256 proposalId)',
  'function reportProposalResult(uint256 proposalId, uint16 stageId, uint8 resultType, bool tryAdvance)',
  'function execute(uint256 proposalId)',
  'function advanceProposal(uint256 proposalId)',
  'function cancel(uint256 proposalId)',
  'function state(uint256 proposalId) view returns (uint8)',
  'function getProposal(uint256 proposalId) view returns (Proposal)',
  'function getBodyProposalId(uint256 proposalId, uint16 stageId, address body) view returns (uint256)',
  'function getStages(uint256 index) view returns (Stage[])',
  'function updateStages(Stage[] stages)',
  PROPOSAL_CREATED,
  'event ProposalExecuted(uint256 indexed proposalId)',
  'event ProposalAdvanced(uint256 indexed proposalId, uint16 indexed stageId, address indexed sender)',
  'event ProposalCanceled(uint256 indexed proposalId, uint16 indexed stageId, address indexed sender)',
  'error NonexistentProposal(uint256 proposalId)',
  'error ProposalExecutionForbidden(uint256 proposalId)',
  'error ProposalAdvanceForbidden(uint256 proposalId)',
  'error UnexpectedProposalState(uint256 proposalId, uint8 currentState, bytes32 allowedStates)',
  'error ProposalCanNotBeCancelled(uint256 proposalId, uint16 stageId)',
  'error SubProposalCreationFailed(address body, bytes reason)',
  'error DaoUnauthorized(address dao, address where, address who, bytes32 permissionId)',
])

export const entryPointAbi = parseAbi([
  'struct PackedUserOperation { address sender; uint256 nonce; bytes initCode; bytes callData; bytes32 accountGasLimits; uint256 preVerificationGas; bytes32 gasFees; bytes paymasterAndData; bytes signature; }',
  'function handleOps(PackedUserOperation[] ops, address beneficiary)',
  'function getUserOpHash(PackedUserOperation userOp) view returns (bytes32)',
  'event UserOperationEvent(bytes32 indexed userOpHash, address indexed sender, address indexed paymaster, uint256 nonce, bool success, uint256 actualGasCost, uint256 actualGasUsed)',
  'event UserOperationRevertReason(bytes32 indexed userOpHash, address indexed sender, uint256 nonce, bytes revertReason)',
  'error FailedOp(uint256 opIndex, string reason)',
  'error FailedOpWithRevert(uint256 opIndex, string reason, bytes inner)',
  'error Reentrancy()',
])

export const pqAccountAbi = parseAbi([
  'function execute(address target, uint256 value, bytes data)',
  'function createAccount(bytes32 publicKey, uint256 salt) returns (address)',
])

/** Common token calls. Only ever used to describe an action whose target we don't know. */
export const tokenAbi = parseAbi([
  'function transfer(address to, uint256 amount)',
  'function approve(address spender, uint256 amount)',
  'function transferFrom(address from, address to, uint256 amount)',
])
