import { Connection } from "@solana/web3.js";
import { DEVNET_RPC, loadOrCreateKeypair, tryFund } from "./anchor.js";

/** Generate (or load) the local devnet signer and try to fund it. */
async function main() {
  const kp = loadOrCreateKeypair();
  console.log(`Devnet signer: ${kp.publicKey.toBase58()}`);
  const connection = new Connection(DEVNET_RPC, "confirmed");
  const balance = await tryFund(connection, kp);
  console.log(`Balance: ${balance / 1e9} SOL (devnet)`);
  if (balance === 0)
    console.log(
      "Faucet did not fund it. Manual: https://faucet.solana.com or " +
        "`solana airdrop 1 <address> --url devnet`.",
    );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
