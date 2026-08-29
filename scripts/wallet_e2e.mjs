/**
 * Wallet-path E2E: proves the exact ABI/gas path a MetaMask wallet follows in
 * the serverless demo — the browser wallet IS the vault's oracle.
 *
 *   node scripts/wallet_e2e.mjs
 *
 * Live leg (only when forge + anvil are on PATH):
 *   1. anvil on a free port (deterministic dev keys, no funds needed)
 *   2. Deploy.s.sol deploys ParimutuelMarket with anvil key 0 (key A) as oracle
 *   3. from browser-equivalent viem wallet clients, key A signs the oracle ops
 *      and key B signs the bettor ops — the Express server is off the chain
 *      path entirely:
 *        createMarket  (key A, oracle)   → market Open
 *        placeBet      (key B, bettor)   → stake lands in the pool
 *        resolveMarket (key A, oracle)   → market Resolved
 *        claimReward   (key B, bettor)   → payout lands in the wallet
 *
 * Skip leg (no foundry): the viem write path is validated by static
 * encoding — placeBet's selector/args must match shared/abi.json.
 */

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createPublicClient, createWalletClient, defineChain, http } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const FOUNDRY = path.join(process.env.HOME || '', '.foundry', 'bin')
const bin = (name) => {
  const local = path.join(FOUNDRY, name)
  return fs.existsSync(local) ? local : name
}
const PLAYABLE = fs.existsSync(path.join(FOUNDRY, 'forge')) && fs.existsSync(path.join(FOUNDRY, 'anvil'))

const ABI = JSON.parse(fs.readFileSync(path.join(ROOT, 'shared', 'abi.json'), 'utf8'))
const STAKE = 1_000_000_000_000_000n

let failures = 0
function check(name, cond, detail = '') {
  const mark = cond ? 'PASS' : 'FAIL'
  if (!cond) failures += 1
  console.log(`${mark} ${name}${detail ? ` — ${detail}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const freePort = () => 30000 + Math.floor(Math.random() * 20000)
const run = (cmd, args, opts = {}) => new Promise((resolve) => {
  const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], ...opts })
  let out = ''
  child.stdout.on('data', (d) => { out += d })
  child.stderr.on('data', (d) => { out += d })
  child.on('close', (code) => resolve({ code, out }))
})
const started = []

if (!PLAYABLE) {
  console.log('SKIP live wallet leg — forge/anvil not found under ~/.foundry/bin')
  const { encodeFunctionData } = await import('viem')
  const placeBet = ABI.find((a) => a.name === 'placeBet')
  const claim = ABI.find((a) => a.name === 'claimReward')
  // 0x6e553f65 = placeBet(uint256,uint8); 0x4b1c4f97 = claimReward(uint256)
  const placeData = encodeFunctionData({ abi: [placeBet], functionName: 'placeBet', args: [1n, 1n] })
  const claimData = encodeFunctionData({ abi: [claim], functionName: 'claimReward', args: [1n] })
  check('placeBet selector matches the vault ABI', placeData.startsWith('0x6e553f65'), placeData.slice(0, 10))
  check('claimReward selector matches the vault ABI', claimData.startsWith('0x4b1c4f97'), claimData.slice(0, 10))
  console.log(failures === 0 ? '\nALL GREEN (static)' : `\n${failures} FAILURE(S)`)
  process.exit(failures === 0 ? 0 : 1)
}

/* ------------------------------------------------------------------ */
/* live leg — serverless browser-oracle loop                           */
/* ------------------------------------------------------------------ */

const probe = await run(bin('anvil'), ['--version'])
if (probe.code !== 0) {
  console.log(`SKIP live wallet leg — anvil unusable: ${probe.out.split('\n')[0]}`)
  process.exit(0)
}

const RPC_PORT = freePort()
const RPC = `http://127.0.0.1:${RPC_PORT}`

const anvil = spawn(bin('anvil'), ['-p', String(RPC_PORT)], { stdio: ['ignore', 'pipe', 'pipe'] })
started.push(anvil)
let anvilOut = ''
anvil.stdout.on('data', (d) => { anvilOut += d })
anvil.stderr.on('data', (d) => { anvilOut += d })

for (let i = 0; i < 150; i += 1) {
  try {
    const id = await fetch(RPC, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }),
    }).then((r) => r.json())
    if (id?.result) break
  } catch { /* not up yet */ }
  await sleep(100)
}

// The standard anvil dev set is printed on boot; take keys 0 and 1 from it so
// the script never hardcodes a key the node has not confirmed.
const anvilKeys = [...anvilOut.matchAll(/^\((\d+)\)\s+0x([0-9a-fA-F]{64})\s*$/gm)].map((m) => `0x${m[2].toLowerCase()}`)
check('anvil exposes its deterministic dev keys', anvilKeys.length >= 2, `found ${anvilKeys.length}`)
if (anvilKeys.length < 2) {
  console.log(anvilOut)
  for (const p of started) p.kill('SIGKILL')
  process.exit(1)
}
const ORACLE_KEY = anvilKeys[0] // key A — the browser oracle
const WALLET_KEY = anvilKeys[1] // key B — a bettor

const chainId = Number(
  await fetch(RPC, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }),
  }).then((r) => r.json()).then((r) => r.result),
)
const anvilChain = defineChain({
  id: chainId,
  name: 'anvil',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: [RPC] } },
})
const publicClient = createPublicClient({ chain: anvilChain, transport: http(RPC) })
const oracle = privateKeyToAccount(ORACLE_KEY)
const bettor = privateKeyToAccount(WALLET_KEY)
const oracleClient = createWalletClient({ account: oracle, chain: anvilChain, transport: http(RPC) })
const bettorClient = createWalletClient({ account: bettor, chain: anvilChain, transport: http(RPC) })

// Deploy through the repo's own script, like any other network. Deploy.s.sol
// reads its key from PRIVATE_KEY and its oracle from ORACLE_ADDRESS — here the
// oracle is key A, the wallet that will sign the oracle ops from the browser.
const deploy = await run(bin('forge'), ['script', 'Deploy', '--rpc-url', RPC, '--broadcast'], {
  cwd: path.join(ROOT, 'contracts'),
  env: { ...process.env, PRIVATE_KEY: ORACLE_KEY, ORACLE_ADDRESS: oracle.address },
})
const MARKET = deploy.out.match(/Market at:\s+(0x[0-9a-fA-F]{40})/)?.[1]
check('forge deploy succeeded', Boolean(MARKET), `code=${deploy.code} ${deploy.out.trim().split('\n').at(-1) ?? ''}`)
if (!MARKET) {
  console.log(deploy.out)
  for (const p of started) p.kill('SIGKILL')
  process.exit(1)
}
const onChainOracle = await publicClient.readContract({ address: MARKET, abi: ABI, functionName: 'oracle' })
check('vault oracle is key A', onChainOracle.toLowerCase() === oracle.address.toLowerCase(), onChainOracle)

/* The full browser-oracle loop, all signed from 'the browser side' (viem
   wallet clients). The Express server is not started at all. */
const marketId = 42n
// A 60s window mirrors the browser oracle exactly. Anvil's receipt polling can
// lag a few seconds, so a short window would expire mid-test — the same
// BettingStillOpen race the frontend retries on. We fast-forward the clock
// with evm_increaseTime before resolving instead of waiting the full minute.
const WINDOW = 60

/** Fast-forward the anvil clock past the betting window. */
const closeWindow = async () => {
  await fetch(RPC, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'evm_increaseTime', params: [WINDOW + 1] }),
  })
  await fetch(RPC, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'evm_mine', params: [] }),
  })
}

/* 1. create — the oracle (key A) opens the market. The window is relative to
      the chain's own clock (anvil's can be fast-forwarded by closeWindow). */
const createHash = await oracleClient.writeContract({
  address: MARKET, abi: ABI, functionName: 'createMarket',
  args: [marketId, (await publicClient.getBlock()).timestamp + BigInt(WINDOW)],
})
const createRcpt = await publicClient.waitForTransactionReceipt({ hash: createHash })
check('oracle createMarket mined', createRcpt.status === 'success', createHash)
const created = await publicClient.readContract({ address: MARKET, abi: ABI, functionName: 'getMarket', args: [marketId] })
check('market is Open with a window', Number(created[0]) === 0 && Number(created[4]) > 0, `state=${created[0]} ends=${created[4]}`)

/* 2. placeBet — a bettor (key B) stakes into the YES pool. */
const betHash = await bettorClient.writeContract({
  account: bettor, address: MARKET, abi: ABI, functionName: 'placeBet',
  args: [marketId, 1], value: STAKE,
})
const betRcpt = await publicClient.waitForTransactionReceipt({ hash: betHash })
check('bettor placeBet mined', betRcpt.status === 'success', betHash)
const afterBet = await publicClient.readContract({ address: MARKET, abi: ABI, functionName: 'getMarket', args: [marketId] })
check('stake landed in the YES pool', afterBet[1] === STAKE, `yesTotal=${afterBet[1]}`)

/* 3. resolve — the oracle (key A) resolves after the window closes. */
await closeWindow()
const resolveHash = await oracleClient.writeContract({
  address: MARKET, abi: ABI, functionName: 'resolveMarket',
  args: [marketId, 1], // YES wins
})
const resolveRcpt = await publicClient.waitForTransactionReceipt({ hash: resolveHash })
check('oracle resolveMarket mined', resolveRcpt.status === 'success', resolveHash)
const resolved = await publicClient.readContract({ address: MARKET, abi: ABI, functionName: 'getMarket', args: [marketId] })
check('market is Resolved with YES winning', Number(resolved[0]) === 1 && Number(resolved[3]) === 1, `state=${resolved[0]} winner=${resolved[3]}`)

/* 4. claim — the bettor (key B) pulls its payout. */
const claimable = await publicClient.readContract({ address: MARKET, abi: ABI, functionName: 'getClaimable', args: [marketId, bettor.address] })
check('on-chain getClaimable equals the pool', claimable === STAKE, `${claimable}`)
const before = await publicClient.getBalance({ address: bettor.address })
const claimHash = await bettorClient.writeContract({
  account: bettor, address: MARKET, abi: ABI, functionName: 'claimReward', args: [marketId],
})
const claimRcpt = await publicClient.waitForTransactionReceipt({ hash: claimHash })
check('bettor claimReward mined', claimRcpt.status === 'success', claimHash)
const after = await publicClient.getBalance({ address: bettor.address })
// Balance moved by the payout minus the claim tx's own gas.
const gasCost = BigInt(claimRcpt.gasUsed) * BigInt(claimRcpt.effectiveGasPrice)
check(
  'payout net of gas landed in the wallet',
  after - before + gasCost === claimable,
  `delta=${after - before} gasCost=${gasCost}`,
)
const afterClaimable = await publicClient.readContract({ address: MARKET, abi: ABI, functionName: 'getClaimable', args: [marketId, bettor.address] })
check('claim leaves nothing behind', afterClaimable === 0n, `${afterClaimable}`)

for (let i = started.length - 1; i >= 0; i -= 1) {
  try { await started[i].kill('SIGKILL') } catch { /* already gone */ }
}

console.log(failures === 0 ? '\nALL GREEN' : `\n${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
