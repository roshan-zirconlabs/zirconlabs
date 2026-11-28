-- DropIndex
DROP INDEX "Payment_txHash_key";

-- AlterTable
ALTER TABLE "Bot" ADD COLUMN     "activatedAt" TIMESTAMP(3),
ADD COLUMN     "hookNonce" TEXT NOT NULL DEFAULT md5(random()::text || clock_timestamp()::text);

-- AlterTable
ALTER TABLE "ChainCursor" ADD COLUMN     "scannedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Payment" ADD COLUMN     "logIndex" INTEGER;

-- AlterTable
ALTER TABLE "WalletWithdrawal" ADD COLUMN     "relayTxId" TEXT;

-- CreateTable
CREATE TABLE "UnmatchedTransfer" (
    "id" TEXT NOT NULL,
    "txHash" TEXT NOT NULL,
    "logIndex" INTEGER NOT NULL,
    "token" TEXT NOT NULL,
    "fromAddress" TEXT NOT NULL,
    "amountUnits" TEXT NOT NULL,
    "blockNumber" INTEGER NOT NULL,
    "blockTime" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UnmatchedTransfer_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "UnmatchedTransfer_txHash_logIndex_key" ON "UnmatchedTransfer"("txHash", "logIndex");

-- CreateIndex
CREATE UNIQUE INDEX "Payment_txHash_logIndex_key" ON "Payment"("txHash", "logIndex");


-- Two open invoices can never ask for the same amount, or a transfer could
-- pay the wrong one.
CREATE UNIQUE INDEX "Payment_pending_amount_key" ON "Payment"("amountUnits") WHERE "status" = 'PENDING';
