-- A model's main source can be another of its pages: where its files came from is then kept apart.
ALTER TABLE "Print" ADD COLUMN "filesProvider" TEXT;
ALTER TABLE "Print" ADD COLUMN "filesExternalId" TEXT;
-- How the main source was among the model's links before, given back when another takes its place.
ALTER TABLE "Print" ADD COLUMN "mainSourceLink" JSONB;

CREATE INDEX "Print_userId_filesProvider_filesExternalId_idx" ON "Print"("userId", "filesProvider", "filesExternalId");
