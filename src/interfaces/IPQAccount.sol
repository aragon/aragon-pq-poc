// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// Hand-written subset of src/pq-account and of ERC-4337 EntryPoint v0.9.

interface IPQAccount {
    function owner() external view returns (bytes32 publicKey);
    function entryPoint() external view returns (address);
    function proofVerifier() external view returns (address);
    function execute(address target, uint256 value, bytes calldata data) external;
}

interface IPQAccountFactory {
    function accountImplementation() external view returns (address);
    function createAccount(bytes32 publicKey, uint256 salt) external returns (address);
    function getAddress(bytes32 publicKey, uint256 salt) external view returns (address);
}

struct PackedUserOperation {
    address sender;
    uint256 nonce;
    bytes initCode;
    bytes callData;
    bytes32 accountGasLimits;
    uint256 preVerificationGas;
    bytes32 gasFees;
    bytes paymasterAndData;
    bytes signature;
}

interface IEntryPoint {
    event UserOperationEvent(
        bytes32 indexed userOpHash,
        address indexed sender,
        address indexed paymaster,
        uint256 nonce,
        bool success,
        uint256 actualGasCost,
        uint256 actualGasUsed
    );

    error FailedOp(uint256 opIndex, string reason);

    function handleOps(PackedUserOperation[] calldata ops, address payable beneficiary) external;
    function getUserOpHash(PackedUserOperation calldata userOp) external view returns (bytes32);
    function getNonce(address sender, uint192 key) external view returns (uint256);
    function senderCreator() external view returns (address);
}
