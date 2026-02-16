import * as anchor from "@coral-xyz/anchor";
import { Program } from "@coral-xyz/anchor";
import { LAMPORTS_PER_SOL, PublicKey, SendTransactionError } from "@solana/web3.js";
import { GetCommitmentSignature } from "@magicblock-labs/ephemeral-rollups-sdk";
import { ErStateAccount } from "../target/types/er_state_account";

const Queue = new PublicKey("Cuj97ggrhhidhbu39TijNVqE74xvKJ69gDervRUXAxGh");
const ERQueue = new PublicKey("5hBR571xnXppuCPveTrctfTU7tJLSN94nq7kv7FRK5Tc");

const sleep = (ms: number): Promise<void> => {
  return new Promise((resolve) => setTimeout(resolve, ms));
};


describe("er-state-account", () => {
  // Configure the client to use the local cluster.
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);

  const providerEphemeralRollup = new anchor.AnchorProvider(
    new anchor.web3.Connection(
      process.env.EPHEMERAL_PROVIDER_ENDPOINT ||
        "https://devnet.magicblock.app/",
      {
        wsEndpoint:
          process.env.EPHEMERAL_WS_ENDPOINT || "wss://devnet.magicblock.app/",
      },
    ),
    anchor.Wallet.local(),
  );
  console.log("Base Layer Connection: ", provider.connection.rpcEndpoint);
  console.log(
    "Ephemeral Rollup Connection: ",
    providerEphemeralRollup.connection.rpcEndpoint,
  );
  console.log(`Current SOL Public Key: ${anchor.Wallet.local().publicKey}`);

  before(async function () {
    const balance = await provider.connection.getBalance(
      anchor.Wallet.local().publicKey,
    );
    console.log("Current balance is", balance / LAMPORTS_PER_SOL, " SOL", "\n");
  });

  const program = anchor.workspace.erStateAccount as Program<ErStateAccount>;

  // program with ephemeral provider
  const ephemeralProgram = new anchor.Program(
    program.idl,
    providerEphemeralRollup
  ) as typeof program;

  const userAccount = anchor.web3.PublicKey.findProgramAddressSync(
    [Buffer.from("user"), anchor.Wallet.local().publicKey.toBuffer()],
    program.programId,
  )[0];

  let baseLayerDataBeforeUndelegate: string | null = null;

  xit("Is initialized!", async () => {
    // Add your test here.
    const tx = await program.methods
      .initialize()
      .accountsPartial({
        user: anchor.Wallet.local().publicKey,
        userAccount: userAccount,
        systemProgram: anchor.web3.SystemProgram.programId,
      })
      .rpc();
    console.log("User Account initialized: ", tx);

    const userData = await program.account.userAccount.fetch(userAccount);
    console.log("new user data: ", userData.data.toString());
  });

  xit("Update State!", async () => {
    const tx = await program.methods
      .update(new anchor.BN(42))
      .accountsPartial({
        user: anchor.Wallet.local().publicKey,
        userAccount: userAccount,
      })
      .rpc();
    console.log("\nUser Account State Updated: ", tx);

    const userData = await program.account.userAccount.fetch(userAccount);
    console.log("new user data: ", userData.data.toString());
  });

  it("Update state using randomness on Base Layer", async () => {
    const seed = Math.floor(Math.random() * 255);

    const tx = await program.methods
      .requestRandomness(seed)
      .accounts({ payer: anchor.Wallet.local().publicKey, oracleQueue: Queue })
      .rpc();

    await sleep(5000);

    const userData = await program.account.userAccount.fetch(userAccount);
    console.log("new user data: ", userData.data.toString());
  });

  it("Delegate to ER", async () => {
    let tx = await program.methods
      .delegate()
      .accountsPartial({
        user: anchor.Wallet.local().publicKey,
        userAccount: userAccount,
        validator: new PublicKey("MAS1Dt9qreoRMQ14YQuhg8UTZMMzDdKhmkZMECCzk57"),
        systemProgram: anchor.web3.SystemProgram.programId,
      })
      .rpc({ skipPreflight: true });

    console.log("\nUser Account Delegated to Ephemeral Rollup: ", tx);
  });
  
  it("Commit to Base Layer", async () => {
    const beforeBase = await program.account.userAccount.fetch(userAccount);
    const beforeBaseData = beforeBase.data.toString();

    const beforeEr = await ephemeralProgram.account.userAccount.fetch(userAccount);
    const beforeErData = beforeEr.data.toString();

    const maxAttempts = 5;
    let txHash: string | null = null;
    let lastError: unknown;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        let tx = await ephemeralProgram.methods
          .updateCommit(new anchor.BN(666))
          .accountsPartial({
            user: providerEphemeralRollup.wallet.publicKey,
            userAccount: userAccount,
          })
          .transaction();

        tx.feePayer = providerEphemeralRollup.wallet.publicKey;
        tx.recentBlockhash = (
          await providerEphemeralRollup.connection.getLatestBlockhash()
        ).blockhash;
        tx = await providerEphemeralRollup.wallet.signTransaction(tx);

        txHash = await providerEphemeralRollup.sendAndConfirm(tx, [], {
          skipPreflight: false,
        });
        break;
      } catch (error) {
        lastError = error;
        if (error instanceof SendTransactionError) {
          try {
            const logs = await error.getLogs(providerEphemeralRollup.connection);
            if (logs?.length) {
              console.log(`updateCommit attempt ${attempt} logs:\n${logs.join("\n")}`);
            }
          } catch (logError) {
            const logErrorMessage =
              logError instanceof Error ? logError.message : String(logError);
            console.log(
              `updateCommit attempt ${attempt} log retrieval failed: ${logErrorMessage}`,
            );
          }
        }

        const message = error instanceof Error ? error.message : String(error);
        const isTransientWritableMismatch = message.includes(
          "Transaction loads a writable account that cannot be written",
        );

        if (!isTransientWritableMismatch || attempt === maxAttempts) {
          throw error;
        }

        await sleep(2000);
      }
    }

    if (!txHash) {
      throw lastError instanceof Error
        ? lastError
        : new Error("Commit failed after retries");
    }

    console.log("\nUser Account State Updated: ", txHash);

    const erAfter = await ephemeralProgram.account.userAccount.fetch(userAccount);
    const erAfterData = erAfter.data.toString();
    const baseAfterCommit = await program.account.userAccount.fetch(userAccount);
    const baseAfterCommitData = baseAfterCommit.data.toString();

    baseLayerDataBeforeUndelegate = beforeBaseData;

    console.log("Base layer user data before commit: ", beforeBaseData);
    console.log("Base layer user data after commit: ", baseAfterCommitData);
    console.log("ER user data before commit: ", beforeErData);
    console.log("ER user data after commit: ", erAfterData);

    if (erAfterData === beforeErData) {
      throw new Error("Commit expected data change on ER, but data stayed the same");
    }
    if (erAfterData !== "666") {
      throw new Error(`Commit expected ER data=666, got ${erAfterData}`);
    }
    if (baseAfterCommitData !== beforeBaseData) {
      throw new Error(
        `Base layer changed before undelegate: before=${beforeBaseData}, after=${baseAfterCommitData}`,
      );
    }

    const commitmentSignature = await GetCommitmentSignature(
      txHash,
      providerEphemeralRollup.connection,
    );
    if (!commitmentSignature) {
      throw new Error("Commitment signature was not produced");
    }

    console.log("Commitment signature on base layer: ", commitmentSignature);
  });

  it("Request randomness on ER", async () => {
    const seed = Math.floor(Math.random() * 255);

    const tx = await ephemeralProgram.methods
      .requestRandomness(seed)
      .accounts({
        payer: anchor.Wallet.local().publicKey,
        oracleQueue: ERQueue,
      })
      .rpc();

    console.log("tx: ", tx);

    await sleep(3000);
    const userData = await ephemeralProgram.account.userAccount.fetch(userAccount);
    const baseLayerData = await program.account.userAccount.fetch(userAccount);
    console.log("new user data: ", userData.data.toString());

    if (
      baseLayerDataBeforeUndelegate !== null &&
      baseLayerData.data.toString() !== baseLayerDataBeforeUndelegate
    ) {
      throw new Error(
        `Base layer changed before undelegate: expected=${baseLayerDataBeforeUndelegate}, got=${baseLayerData.data.toString()}`,
      );
    }
  });

  it("Commit and undelegate from ER", async () => {
    const erBeforeUndelegate = await ephemeralProgram.account.userAccount.fetch(userAccount);
    const erBeforeUndelegateData = erBeforeUndelegate.data.toString();

    let tx = await ephemeralProgram.methods
      .undelegate()
      .accounts({
        user: providerEphemeralRollup.wallet.publicKey,
      })
      .transaction();

    tx.feePayer = providerEphemeralRollup.wallet.publicKey;

    tx.recentBlockhash = (
      await providerEphemeralRollup.connection.getLatestBlockhash()
    ).blockhash;
    tx = await providerEphemeralRollup.wallet.signTransaction(tx);
    const txHash = await providerEphemeralRollup.sendAndConfirm(tx, [], {
      skipPreflight: false,
    });

    console.log("\nUser Account Undelegated: ", txHash);

    await sleep(5000);

    const baseAfter = await program.account.userAccount.fetch(userAccount);
    const baseAfterData = baseAfter.data.toString();
    console.log("Base layer user data after undelegate: ", baseAfterData);

    if (baseAfterData !== erBeforeUndelegateData) {
      throw new Error(
        `Undelegate commit mismatch: base=${baseAfterData}, er=${erBeforeUndelegateData}`,
      );
    }
  });

  xit("Close Account!", async () => {
    const tx = await program.methods
      .close()
      .accountsPartial({
        user: anchor.Wallet.local().publicKey,
        userAccount: userAccount,
        systemProgram: anchor.web3.SystemProgram.programId,
      })
      .rpc();
    console.log("\nUser Account Closed: ", tx);
  });
});
