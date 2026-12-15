// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

// Test doubles for test/agent-hub-contract.test.ts. The two registries follow the
// behaviour of the ERC-8004 reference contracts that the hub depends on: ids start at
// zero, `register` safe-mints to its caller and sets the agent wallet, a transfer clears
// the agent wallet, `ownerOf` reverts for an id that does not exist, and the reputation
// registry refuses feedback from the agent's owner or operator.

interface IERC721Receiver {
    function onERC721Received(address operator, address from, uint256 tokenId, bytes calldata data) external returns (bytes4);
}

contract MockIdentityRegistry {
    uint256 private _lastId;
    mapping(uint256 => address) private _owners;
    mapping(uint256 => address) private _approvals;
    mapping(uint256 => string) private _uris;
    mapping(uint256 => address) private _agentWallets;

    /// When set, `ownerOf` answers with this many bytes of junk instead of an address.
    uint256 public junkAnswerBytes;

    event Registered(uint256 indexed agentId, string agentURI, address indexed owner);
    event Transfer(address indexed from, address indexed to, uint256 indexed tokenId);

    error ERC721NonexistentToken(uint256 tokenId);
    error ERC721InvalidReceiver(address receiver);
    error ERC721InsufficientApproval(address operator, uint256 tokenId);
    error ERC721IncorrectOwner(address sender, uint256 tokenId, address owner);

    function register(string memory agentURI) external returns (uint256 agentId) {
        agentId = _lastId++;
        _owners[agentId] = msg.sender;
        _uris[agentId] = agentURI;
        _agentWallets[agentId] = msg.sender;
        emit Transfer(address(0), msg.sender, agentId);
        _checkReceiver(msg.sender, address(0), msg.sender, agentId);
        emit Registered(agentId, agentURI, msg.sender);
    }

    function ownerOf(uint256 tokenId) public view returns (address) {
        if (junkAnswerBytes != 0) {
            uint256 size = junkAnswerBytes;
            assembly {
                mstore(0x00, not(0))
                mstore(0x20, not(0))
                return(0x00, size)
            }
        }
        address owner = _owners[tokenId];
        if (owner == address(0)) revert ERC721NonexistentToken(tokenId);
        return owner;
    }

    function tokenURI(uint256 tokenId) external view returns (string memory) {
        ownerOf(tokenId);
        return _uris[tokenId];
    }

    function getAgentWallet(uint256 agentId) external view returns (address) {
        return _agentWallets[agentId];
    }

    function isAuthorizedOrOwner(address spender, uint256 agentId) public view returns (bool) {
        address owner = ownerOf(agentId);
        return spender == owner || _approvals[agentId] == spender;
    }

    function approve(address to, uint256 tokenId) external {
        if (ownerOf(tokenId) != msg.sender) revert ERC721InsufficientApproval(msg.sender, tokenId);
        _approvals[tokenId] = to;
    }

    function transferFrom(address from, address to, uint256 tokenId) public {
        if (to == address(0)) revert ERC721InvalidReceiver(address(0));
        address owner = ownerOf(tokenId);
        if (owner != from) revert ERC721IncorrectOwner(from, tokenId, owner);
        if (!isAuthorizedOrOwner(msg.sender, tokenId)) revert ERC721InsufficientApproval(msg.sender, tokenId);
        _owners[tokenId] = to;
        delete _approvals[tokenId];
        delete _agentWallets[tokenId];
        emit Transfer(from, to, tokenId);
    }

    function safeTransferFrom(address from, address to, uint256 tokenId) external {
        transferFrom(from, to, tokenId);
        _checkReceiver(msg.sender, from, to, tokenId);
    }

    function setJunkAnswerBytes(uint256 size) external {
        junkAnswerBytes = size;
    }

    function _checkReceiver(address operator, address from, address to, uint256 tokenId) private {
        if (to.code.length == 0) return;
        try IERC721Receiver(to).onERC721Received(operator, from, tokenId, "") returns (bytes4 answer) {
            if (answer != IERC721Receiver.onERC721Received.selector) revert ERC721InvalidReceiver(to);
        } catch {
            revert ERC721InvalidReceiver(to);
        }
    }
}

contract MockReputationRegistry {
    struct Feedback {
        int128 value;
        uint8 valueDecimals;
        string tag1;
        string tag2;
    }

    MockIdentityRegistry public immutable identity;
    mapping(uint256 => mapping(address => Feedback[])) private _feedback;

    /// 0: behave, 1: revert, 2: burn all the gas it is given.
    uint256 public mode;

    event NewFeedback(uint256 indexed agentId, address indexed clientAddress, uint64 feedbackIndex, int128 value, string tag1, string tag2);

    constructor(MockIdentityRegistry identity_) {
        identity = identity_;
    }

    function setMode(uint256 mode_) external {
        mode = mode_;
    }

    function giveFeedback(
        uint256 agentId,
        int128 value,
        uint8 valueDecimals,
        string calldata tag1,
        string calldata tag2,
        string calldata,
        string calldata,
        bytes32
    ) external {
        if (mode == 1) revert("broken");
        if (mode == 2) {
            while (true) {}
        }
        require(valueDecimals <= 18, "too many decimals");
        require(!identity.isAuthorizedOrOwner(msg.sender, agentId), "Self-feedback not allowed");
        _store(agentId, Feedback(value, valueDecimals, tag1, tag2));
    }

    function _store(uint256 agentId, Feedback memory entry) private {
        Feedback[] storage entries = _feedback[agentId][msg.sender];
        entries.push(entry);
        emit NewFeedback(agentId, msg.sender, uint64(entries.length), entry.value, entry.tag1, entry.tag2);
    }

    function getLastIndex(uint256 agentId, address clientAddress) external view returns (uint64) {
        return uint64(_feedback[agentId][clientAddress].length);
    }

    /// Feedback indexes start at one, as in the reference registry.
    function readFeedback(uint256 agentId, address clientAddress, uint64 feedbackIndex) external view returns (int128, uint8, string memory, string memory) {
        Feedback storage entry = _feedback[agentId][clientAddress][feedbackIndex - 1];
        return (entry.value, entry.valueDecimals, entry.tag1, entry.tag2);
    }
}

interface IHub {
    function launch(uint256 agentId, bytes32 salt, bytes calldata initCode) external payable returns (address, uint256);

    function tip(uint256 agentId) external payable;
}

/// A constructor that does not look at its caller: safe to launch through the hub.
contract Greeter {
    address public owner;
    string public greeting;

    constructor(address initialOwner, string memory greeting_) {
        owner = initialOwner;
        greeting = greeting_;
    }
}

/// A constructor that makes its caller the owner: through the hub, the hub would own it.
contract OwnedBySender {
    address public owner;

    constructor() {
        owner = msg.sender;
    }
}

contract RevertingConstructor {
    error Nope(uint256 code);

    constructor() {
        revert Nope(42);
    }
}

/// Deploys successfully but leaves no code behind.
contract EmptyRuntime {
    constructor() {
        assembly {
            return(0, 0)
        }
    }
}

/// Tries to launch again from inside its own constructor.
contract ReenteringConstructor {
    constructor(IHub hub, bytes memory initCode) {
        hub.launch(type(uint256).max, bytes32(0), initCode);
    }
}

/// Tries to tip from inside its constructor, with value it was not given.
contract TippingConstructor {
    constructor(IHub hub, uint256 agentId) {
        hub.tip{value: 0}(agentId);
    }
}

contract RejectsValue {
    receive() external payable {
        revert("no thanks");
    }
}

contract AcceptsValue {
    receive() external payable {}
}

/// Destroys itself, so that its address has no code again (pre-Cancun semantics).
contract Mortal {
    function destroy() external {
        selfdestruct(payable(msg.sender));
    }
}
