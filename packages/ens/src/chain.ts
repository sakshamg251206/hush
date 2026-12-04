import { parseAbi } from "viem";

/**
 * ENSv2 on Sepolia. Addresses copied from https://docs.ens.domains/learn/deployments
 * (re-read 2026-12-05; identical to the set recorded in docs/DECISIONS.md §1).
 * The Sepolia v2 deployment has been replaced several times — if a call reverts
 * with "function does not exist", re-read that page before touching anything else.
 *
 * NB the deployments page lists the legacy ENSv1 UniversalResolver at the *same*
 * address as the v2 UpgradableUniversalResolverProxy; that is not a typo, the
 * proxy was repointed at v2.
 */
export const ENS = {
  universalResolver: "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe",
  ethRegistrar: "0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3",
  ethRegistry: "0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4",
  permissionedResolverImpl: "0x115eb53f0c60696633855f90b138178fb40b2b2c",
  verifiableFactory: "0xda70306c98e97ece36f997a21368e53298572991",
  mockUsdc: "0x240b0316df57887dbbe58b586508b19e633a14aa",
} as const satisfies Record<string, `0x${string}`>;

export const registrarAbi = parseAbi([
  "function isAvailable(string label) view returns (bool)",
  "function getRegisterPrice(string label, uint64 duration, address paymentToken) view returns (uint256 base, uint256 premium)",
  "function makeCommitment(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, bytes32 referrer) view returns (bytes32)",
  "function commit(bytes32 commitment)",
  "function register(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, address paymentToken, bytes32 referrer) returns (uint256 tokenId)",
  "function MIN_COMMITMENT_AGE() view returns (uint256)",
  "function MAX_COMMITMENT_AGE() view returns (uint256)",
  "function MIN_REGISTER_DURATION() view returns (uint256)",
]);

/**
 * ETHRegistry (the .eth PermissionedRegistry). **Indexed by label string, not by
 * namehash** — `getResolver("hush-skyline")`, not `getResolver(namehash(...))`.
 * Verified on Sepolia 2026-12-05: all three bytes32 variants revert.
 * Each v2 registry only knows its own direct children, so a namehash would be
 * redundant; this is the opposite of the v1 ENS Registry and of the resolver
 * *read* path, which does still take a namehash.
 */
export const registryAbi = parseAbi([
  "function getResolver(string label) view returns (address)",
]);

export const erc20Abi = parseAbi([
  "function mint(address to, uint256 amount)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function decimals() view returns (uint8)",
]);

export const factoryAbi = parseAbi([
  "function deployProxy(address implementation, uint256 salt, bytes data) returns (address proxy)",
  "event ProxyDeployed(address indexed sender, address indexed proxyAddress, uint256 salt, address implementation)",
]);

/**
 * Permissioned Resolver. Two things here are easy to get wrong:
 *
 * 1. **Setters take a DNS-wire-encoded name (`bytes`), not a namehash.** Reads take
 *    a namehash (`bytes32 node`). That asymmetry is deliberate in v2: the setter
 *    needs the labels to check per-label permissions, the getter does not.
 * 2. **There is no `setApprovalForAll` for records.** Delegation is Enhanced Access
 *    Control role grants. `grantRoles()` is disabled on this contract and always
 *    reverts (`EACCannotGrantRoles`), so the only two doors are `grantRootRoles`
 *    (all names this resolver serves, role bitmap) and `grantSetterRoles`
 *    (scoped to one setter + key, still across all names it serves).
 */
export const resolverAbi = parseAbi([
  "function setText(bytes name, string key, string value)",
  "function multicall(bytes[] data) returns (bytes[])",
  "function grantSetterRoles(bytes setter, address account)",
  // The root-wide alternative, kept because it is the documented fallback if a
  // per-setter grant is ever rejected. Reads go through the UniversalResolver, so
  // there is deliberately no `text()` here.
  "function grantRootRoles(uint256 roleBitmap, address account)",
  "function initialize((address account, uint256 roleBitmap)[] grants, bytes[] calls)",
]);

/**
 * Role bitmap, from https://docs.ens.domains/ensv2/permissioned-resolver —
 * one nybble per role, so the roles are 4 bits apart, and the *admin* of a role
 * (the right to grant it onward) is the same bit shifted left by 128.
 * We only ever grant ROLE_SET_TEXT, never its admin: an agent must not be able
 * to hand its write access to someone else.
 */
export const ROLE_SET_ADDRESS = 1n << 0n;
export const ROLE_SET_TEXT = 1n << 4n;
