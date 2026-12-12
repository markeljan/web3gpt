// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

/// @notice The parts of the ERC-8004 Identity Registry (an ERC-721) that the hub relies on.
interface IERC8004Identity {
    function register(string calldata agentURI) external returns (uint256 agentId);

    function ownerOf(uint256 agentId) external view returns (address);

    function transferFrom(address from, address to, uint256 agentId) external;
}

/// @notice The part of the ERC-8004 Reputation Registry that the hub relies on.
interface IERC8004Reputation {
    function giveFeedback(
        uint256 agentId,
        int128 value,
        uint8 valueDecimals,
        string calldata tag1,
        string calldata tag2,
        string calldata endpoint,
        string calldata feedbackURI,
        bytes32 feedbackHash
    ) external;
}

/**
 * @title W3GPTAgentHub
 * @notice Registry and launch factory for AI agents on Web3GPT (w3gpt.ai) and metis.fun.
 *
 * An agent is an ERC-8004 identity. Its owner lists it here once, and from then on every
 * contract a user launches with that agent is recorded against it, with the wallet that
 * launched it. That gives each agent an on-chain track record: launches, distinct
 * launchers, ratings from the wallets that really launched with it, tips and launch fees.
 *
 * There are two ways to launch, and both are signed by the user's own wallet:
 *
 *  - `launch` creates the contract through the hub with CREATE2, in one transaction.
 *    Inside the constructor `msg.sender` is the hub, so this path is only for contracts
 *    whose constructor does not depend on its caller. A constructor that makes
 *    `msg.sender` the owner or mints to it would hand that to the hub, for good.
 *  - `recordLaunch` records a contract the caller already created with an ordinary
 *    deployment transaction. The hub recomputes the CREATE address from the caller and
 *    the nonce they give, so only the real deployer can record a contract.
 *
 * The hub has no owner, no admin and no upgrade path, and holds only launch fees and tips
 * until the agent's owner withdraws them.
 *
 * Trust: who owns an agent is whatever the Identity Registry says. The canonical registry
 * is upgradeable, so its upgrade authority could in principle redirect unwithdrawn
 * balances. Every other call to the registries is isolated: launches keep working without
 * them, and a failing Reputation Registry only stops the mirroring of ratings.
 */
contract W3GPTAgentHub {
    string public constant VERSION = "1.0.0";

    /// @notice Pass as `agentId` to launch without attributing the launch to an agent.
    uint256 public constant NO_AGENT = type(uint256).max;

    /// @notice Ratings are 0 to 100, the scale of the ERC-8004 `starred` tag.
    uint8 public constant MAX_SCORE = 100;

    uint256 private constant MAX_AGENT_URI_BYTES = 2048;

    /// @dev Gas given to the Reputation Registry for one mirrored rating.
    uint256 private constant MIRROR_GAS = 500_000;

    /// @dev Gas `rate` must still have before mirroring, so that the registry gets all of
    ///      MIRROR_GAS (only 63/64 of the remaining gas can be forwarded) and gas
    ///      estimation cannot settle on a limit that makes the mirroring fail.
    uint256 private constant MIRROR_GAS_FLOOR = 540_000;

    IERC8004Identity public immutable identityRegistry;
    IERC8004Reputation public immutable reputationRegistry;

    struct Agent {
        bool listed;
        /// Wei charged per launch and credited to the agent. Zero for a free agent.
        uint96 launchFee;
        uint64 launches;
        /// Distinct wallets that launched with this agent.
        uint64 launchers;
        uint64 ratings;
        /// Sum of all scores; the average is `ratingTotal / ratings`.
        uint64 ratingTotal;
        /// Fees and tips not yet withdrawn, in wei.
        uint128 balance;
        /// Fees and tips ever received, in wei.
        uint128 earned;
    }

    struct Launch {
        address launcher;
        uint40 timestamp;
        /// The launcher's rating of the agent for this launch; meaningful when `rated`.
        uint8 score;
        bool rated;
        /// True when created by `launch`, false when recorded with `recordLaunch`.
        bool viaFactory;
        address deployed;
        uint256 agentId;
    }

    /// @notice An agent with its id and current owner, for paged reads.
    struct AgentView {
        uint256 agentId;
        /// The zero address if the Identity Registry no longer reports an owner.
        address owner;
        Agent agent;
    }

    mapping(uint256 agentId => Agent) private _agents;
    uint256[] private _agentIds;
    Launch[] private _launches;
    /// @dev `launchId + 1` for every recorded contract, so zero means "not recorded".
    mapping(address deployed => uint256) private _launchIndex;

    /// @notice Number of launches recorded for a wallet.
    mapping(address launcher => uint256) public launchesBy;
    /// @notice Whether a wallet has launched with an agent.
    mapping(uint256 agentId => mapping(address launcher => bool)) public hasLaunchedWith;
    /// @notice Distinct wallets across all launches.
    uint256 public launcherCount;
    /// @notice All launch fees and tips ever paid through the hub, in wei.
    uint256 public totalValue;

    uint256 private _lock = 1;

    event AgentListed(uint256 indexed agentId, address indexed owner, uint96 launchFee, string agentURI);
    event LaunchFeeUpdated(uint256 indexed agentId, uint96 launchFee);
    event Launched(
        uint256 indexed launchId,
        uint256 indexed agentId,
        address indexed launcher,
        address deployed,
        bool viaFactory,
        uint256 fee,
        bytes32 codeHash
    );
    event Rated(uint256 indexed launchId, uint256 indexed agentId, address indexed rater, uint8 score, bool mirrored);
    event Tipped(uint256 indexed agentId, address indexed from, uint256 amount);
    event Withdrawn(uint256 indexed agentId, address indexed to, uint256 amount);

    error AgentNotListed();
    error AlreadyListed();
    error AlreadyRated();
    error AlreadyRecorded();
    error InsufficientGas();
    error InvalidAgent();
    error InvalidAgentURI();
    error InvalidNonce();
    error InvalidRecipient();
    error InvalidScore();
    error LaunchFailed();
    error NoAgent();
    error NotAgentOwner();
    error NotDeployed();
    error NotLauncher();
    error NothingToWithdraw();
    error NoValue();
    error Reentrancy();
    error RegistryMissing();
    error SelfRating();
    error TransferFailed();
    error UnexpectedToken();
    error UnknownLaunch();
    error WrongFee(uint256 expected);

    modifier nonReentrant() {
        if (_lock != 1) revert Reentrancy();
        _lock = 2;
        _;
        _lock = 1;
    }

    /// @param identity   The ERC-8004 Identity Registry on this chain. Must be deployed.
    /// @param reputation The ERC-8004 Reputation Registry. If nothing is deployed there,
    ///                   ratings are kept in the hub only.
    constructor(IERC8004Identity identity, IERC8004Reputation reputation) {
        if (address(identity).code.length == 0) revert RegistryMissing();
        identityRegistry = identity;
        reputationRegistry = reputation;
    }

    // ---------------------------------------------------------------------------------
    // Agents
    // ---------------------------------------------------------------------------------

    /**
     * @notice Creates an ERC-8004 identity for a new agent, gives it to the caller and
     *         lists it here, in one transaction.
     * @param agentURI  Where the agent's ERC-8004 registration file is served.
     * @param launchFee Wei charged per launch with this agent. Zero for a free agent.
     */
    function registerAgent(string calldata agentURI, uint96 launchFee) external nonReentrant returns (uint256 agentId) {
        uint256 uriLength = bytes(agentURI).length;
        if (uriLength == 0 || uriLength > MAX_AGENT_URI_BYTES) revert InvalidAgentURI();

        // The registry mints to its caller, so the identity passes through the hub.
        agentId = identityRegistry.register(agentURI);
        if (agentId == NO_AGENT) revert InvalidAgent();
        if (_agents[agentId].listed) revert AlreadyListed();
        identityRegistry.transferFrom(address(this), msg.sender, agentId);
        if (_ownerOf(agentId) != msg.sender) revert TransferFailed();

        _list(agentId, launchFee, agentURI);
    }

    /// @notice Lists an ERC-8004 identity the caller already owns.
    function listAgent(uint256 agentId, uint96 launchFee) external nonReentrant {
        if (agentId == NO_AGENT) revert InvalidAgent();
        if (_agents[agentId].listed) revert AlreadyListed();
        if (_ownerOf(agentId) != msg.sender) revert NotAgentOwner();

        _list(agentId, launchFee, "");
    }

    /// @notice Changes the fee per launch. Only the agent's current owner may call this.
    function setLaunchFee(uint256 agentId, uint96 launchFee) external nonReentrant {
        Agent storage agent = _agents[agentId];
        if (!agent.listed) revert AgentNotListed();
        if (_ownerOf(agentId) != msg.sender) revert NotAgentOwner();

        agent.launchFee = launchFee;
        emit LaunchFeeUpdated(agentId, launchFee);
    }

    // ---------------------------------------------------------------------------------
    // Launches
    // ---------------------------------------------------------------------------------

    /**
     * @notice Creates a contract with CREATE2 and records it for the caller.
     * @dev    `msg.sender` inside the constructor is this hub. Use `recordLaunch` for
     *         contracts whose constructor depends on its caller. No value is forwarded
     *         to the constructor: `msg.value` must be exactly the agent's launch fee.
     * @param agentId  A listed agent, or `NO_AGENT`.
     * @param salt     Any value. It is combined with the caller, so two wallets never
     *                 compete for the same address.
     * @param initCode Creation bytecode followed by the ABI-encoded constructor arguments.
     */
    function launch(
        uint256 agentId,
        bytes32 salt,
        bytes calldata initCode
    ) external payable nonReentrant returns (address deployed, uint256 launchId) {
        uint256 fee = _collectFee(agentId);

        bytes32 senderSalt = keccak256(abi.encode(msg.sender, salt));
        bytes memory code = initCode;
        assembly ("memory-safe") {
            deployed := create2(0, add(code, 0x20), mload(code), senderSalt)
            if iszero(deployed) {
                // Pass the constructor's own revert data on, when it gave any.
                let size := returndatasize()
                if size {
                    let ptr := mload(0x40)
                    returndatacopy(ptr, 0, size)
                    revert(ptr, size)
                }
            }
        }
        if (deployed == address(0) || deployed.code.length == 0) revert LaunchFailed();

        launchId = _record(agentId, deployed, true, fee);
    }

    /**
     * @notice Records a contract the caller created with an ordinary deployment
     *         transaction. `msg.value` must be exactly the agent's launch fee.
     * @param agentId     A listed agent, or `NO_AGENT`.
     * @param deployNonce The nonce of the caller's deployment transaction.
     */
    function recordLaunch(
        uint256 agentId,
        uint256 deployNonce
    ) external payable nonReentrant returns (address deployed, uint256 launchId) {
        uint256 fee = _collectFee(agentId);

        deployed = computeCreateAddress(msg.sender, deployNonce);
        if (deployed.code.length == 0) revert NotDeployed();

        launchId = _record(agentId, deployed, false, fee);
    }

    /**
     * @notice Rates the agent behind one of the caller's own launches, once, from 0 to 100.
     * @dev    The rating is also sent to the ERC-8004 Reputation Registry with the hub as
     *         the client, tagged `starred`, so that every rating there from this hub comes
     *         from a wallet that launched with the agent. A registry that rejects it does
     *         not block the rating here.
     */
    function rate(uint256 launchId, uint8 score) external nonReentrant {
        if (launchId >= _launches.length) revert UnknownLaunch();
        Launch storage record = _launches[launchId];
        if (record.launcher != msg.sender) revert NotLauncher();
        if (record.rated) revert AlreadyRated();
        if (score > MAX_SCORE) revert InvalidScore();
        uint256 agentId = record.agentId;
        if (agentId == NO_AGENT) revert NoAgent();
        if (_ownerOf(agentId) == msg.sender) revert SelfRating();

        record.rated = true;
        record.score = score;
        Agent storage agent = _agents[agentId];
        agent.ratings += 1;
        agent.ratingTotal += score;

        emit Rated(launchId, agentId, msg.sender, score, _mirrorRating(agentId, score));
    }

    // ---------------------------------------------------------------------------------
    // Value
    // ---------------------------------------------------------------------------------

    /// @notice Sends the attached value to a listed agent as a tip.
    function tip(uint256 agentId) external payable nonReentrant {
        if (msg.value == 0) revert NoValue();
        if (!_agents[agentId].listed) revert AgentNotListed();

        _credit(agentId, msg.value);
        emit Tipped(agentId, msg.sender, msg.value);
    }

    /// @notice Pays out an agent's fees and tips. Only the agent's current owner may call
    ///         this, so withdraw before transferring an identity: the balance goes with it.
    function withdraw(uint256 agentId, address payable to) external nonReentrant returns (uint256 amount) {
        if (_ownerOf(agentId) != msg.sender) revert NotAgentOwner();
        if (to == address(0)) revert InvalidRecipient();
        Agent storage agent = _agents[agentId];
        amount = agent.balance;
        if (amount == 0) revert NothingToWithdraw();

        agent.balance = 0;
        (bool sent, ) = to.call{value: amount}("");
        if (!sent) revert TransferFailed();
        emit Withdrawn(agentId, to, amount);
    }

    // ---------------------------------------------------------------------------------
    // Views
    // ---------------------------------------------------------------------------------

    function agentCount() external view returns (uint256) {
        return _agentIds.length;
    }

    function launchCount() external view returns (uint256) {
        return _launches.length;
    }

    /// @notice Headline numbers in one call.
    function totals() external view returns (uint256 agents, uint256 launches, uint256 launchers, uint256 value) {
        return (_agentIds.length, _launches.length, launcherCount, totalValue);
    }

    function getAgent(uint256 agentId) external view returns (Agent memory) {
        return _agents[agentId];
    }

    /// @notice The current owner of an agent, or the zero address if the registry reports none.
    function agentOwner(uint256 agentId) external view returns (address) {
        return _ownerOf(agentId);
    }

    /// @notice Listed agents in listing order, starting at `offset`, at most `limit` of them.
    function getAgents(uint256 offset, uint256 limit) external view returns (AgentView[] memory page) {
        uint256 end = _pageEnd(offset, limit, _agentIds.length);
        page = new AgentView[](end - offset);
        for (uint256 i = offset; i < end; ++i) {
            uint256 agentId = _agentIds[i];
            page[i - offset] = AgentView({agentId: agentId, owner: _ownerOf(agentId), agent: _agents[agentId]});
        }
    }

    function getLaunch(uint256 launchId) external view returns (Launch memory) {
        if (launchId >= _launches.length) revert UnknownLaunch();
        return _launches[launchId];
    }

    /// @notice Launches in the order they were recorded, starting at `offset`, at most `limit` of them.
    function getLaunches(uint256 offset, uint256 limit) external view returns (Launch[] memory page) {
        uint256 end = _pageEnd(offset, limit, _launches.length);
        page = new Launch[](end - offset);
        for (uint256 i = offset; i < end; ++i) {
            page[i - offset] = _launches[i];
        }
    }

    /// @notice Whether a contract was recorded here, and under which launch id.
    function launchIdOf(address deployed) external view returns (bool recorded, uint256 launchId) {
        uint256 index = _launchIndex[deployed];
        return index == 0 ? (false, 0) : (true, index - 1);
    }

    /// @notice The address `launch` will create for `launcher` with this salt and init code.
    function predictLaunchAddress(
        address launcher,
        bytes32 salt,
        bytes32 initCodeHash
    ) external view returns (address) {
        bytes32 senderSalt = keccak256(abi.encode(launcher, salt));
        return
            address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), senderSalt, initCodeHash)))));
    }

    /// @notice The address of a contract created by `deployer` in the transaction with this nonce.
    function computeCreateAddress(address deployer, uint256 nonce) public pure returns (address) {
        if (nonce > type(uint64).max) revert InvalidNonce();

        // RLP of [deployer, nonce]: a list header, a 20-byte string, then the nonce as
        // the shortest big-endian integer (zero is the empty string, 0x80).
        bytes memory encoded;
        if (nonce == 0) {
            encoded = abi.encodePacked(bytes1(0xd6), bytes1(0x94), deployer, bytes1(0x80));
        } else if (nonce < 0x80) {
            encoded = abi.encodePacked(bytes1(0xd6), bytes1(0x94), deployer, uint8(nonce));
        } else {
            uint256 length = 1;
            while (nonce >> (8 * length) != 0) {
                ++length;
            }
            bytes memory nonceBytes = new bytes(length);
            for (uint256 i = 0; i < length; ++i) {
                nonceBytes[i] = bytes1(uint8(nonce >> (8 * (length - 1 - i))));
            }
            encoded = abi.encodePacked(
                bytes1(uint8(0xd6 + length)),
                bytes1(0x94),
                deployer,
                bytes1(uint8(0x80 + length)),
                nonceBytes
            );
        }
        return address(uint160(uint256(keccak256(encoded))));
    }

    /**
     * @notice Accepts an identity only while `registerAgent` is minting it, when the hub
     *         itself is the operator. Any other ERC-721 sent with a safe transfer is refused.
     */
    function onERC721Received(address operator, address, uint256, bytes calldata) external view returns (bytes4) {
        if (msg.sender != address(identityRegistry) || operator != address(this)) revert UnexpectedToken();
        return this.onERC721Received.selector;
    }

    // ---------------------------------------------------------------------------------
    // Internals
    // ---------------------------------------------------------------------------------

    function _list(uint256 agentId, uint96 launchFee, string memory agentURI) private {
        _agents[agentId].listed = true;
        _agents[agentId].launchFee = launchFee;
        _agentIds.push(agentId);
        emit AgentListed(agentId, msg.sender, launchFee, agentURI);
    }

    /// @dev Checks `msg.value` against the agent's fee and credits it. Returns the fee.
    function _collectFee(uint256 agentId) private returns (uint256 fee) {
        if (agentId != NO_AGENT) {
            Agent storage agent = _agents[agentId];
            if (!agent.listed) revert AgentNotListed();
            fee = agent.launchFee;
        }
        if (msg.value != fee) revert WrongFee(fee);
        if (fee != 0) _credit(agentId, fee);
    }

    function _credit(uint256 agentId, uint256 amount) private {
        // All the native currency in existence fits in 128 bits many times over.
        uint128 value = uint128(amount);
        Agent storage agent = _agents[agentId];
        agent.balance += value;
        agent.earned += value;
        totalValue += amount;
    }

    function _record(uint256 agentId, address deployed, bool viaFactory, uint256 fee) private returns (uint256 launchId) {
        if (_launchIndex[deployed] != 0) revert AlreadyRecorded();

        launchId = _launches.length;
        _launches.push(
            Launch({
                launcher: msg.sender,
                timestamp: uint40(block.timestamp),
                score: 0,
                rated: false,
                viaFactory: viaFactory,
                deployed: deployed,
                agentId: agentId
            })
        );
        _launchIndex[deployed] = launchId + 1;

        if (launchesBy[msg.sender]++ == 0) {
            ++launcherCount;
        }
        if (agentId != NO_AGENT) {
            Agent storage agent = _agents[agentId];
            agent.launches += 1;
            if (!hasLaunchedWith[agentId][msg.sender]) {
                hasLaunchedWith[agentId][msg.sender] = true;
                agent.launchers += 1;
            }
        }

        emit Launched(launchId, agentId, msg.sender, deployed, viaFactory, fee, deployed.codehash);
    }

    /// @dev The registry's answer, or the zero address when it has none: ERC-721 reverts
    ///      for a token that does not exist, and a registry that is gone or returns
    ///      anything but one address must not take the hub down with it. Only the first
    ///      32 bytes of the answer are copied, whatever its size.
    function _ownerOf(uint256 agentId) private view returns (address) {
        address registry = address(identityRegistry);
        bytes memory callData = abi.encodeCall(IERC8004Identity.ownerOf, (agentId));
        bool answered;
        uint256 word;
        assembly ("memory-safe") {
            answered := staticcall(gas(), registry, add(callData, 0x20), mload(callData), 0x00, 0x20)
            answered := and(answered, eq(returndatasize(), 0x20))
            word := mload(0x00)
        }
        if (!answered || word >> 160 != 0) {
            return address(0);
        }
        return address(uint160(word));
    }

    function _mirrorRating(uint256 agentId, uint8 score) private returns (bool mirrored) {
        if (address(reputationRegistry).code.length == 0) {
            return false;
        }
        if (gasleft() < MIRROR_GAS_FLOOR) revert InsufficientGas();
        try
            reputationRegistry.giveFeedback{gas: MIRROR_GAS}(
                agentId,
                int128(uint128(score)),
                0,
                "starred",
                "w3gpt-launch",
                "",
                "",
                bytes32(0)
            )
        {
            return true;
        } catch {
            return false;
        }
    }

    function _pageEnd(uint256 offset, uint256 limit, uint256 length) private pure returns (uint256) {
        if (offset >= length) {
            return offset;
        }
        uint256 remaining = length - offset;
        return offset + (limit < remaining ? limit : remaining);
    }
}
