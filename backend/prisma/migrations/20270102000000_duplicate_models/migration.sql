-- Pairs of a user's models that share files and that their owner said aren't duplicates.
CREATE TABLE "DuplicateDismissal" (
    "id" TEXT NOT NULL,
    "printAId" TEXT NOT NULL,
    "printBId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DuplicateDismissal_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "DuplicateDismissal_printAId_printBId_key" ON "DuplicateDismissal"("printAId", "printBId");
CREATE INDEX "DuplicateDismissal_printBId_idx" ON "DuplicateDismissal"("printBId");

ALTER TABLE "DuplicateDismissal" ADD CONSTRAINT "DuplicateDismissal_printAId_fkey" FOREIGN KEY ("printAId") REFERENCES "Print"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DuplicateDismissal" ADD CONSTRAINT "DuplicateDismissal_printBId_fkey" FOREIGN KEY ("printBId") REFERENCES "Print"("id") ON DELETE CASCADE ON UPDATE CASCADE;
