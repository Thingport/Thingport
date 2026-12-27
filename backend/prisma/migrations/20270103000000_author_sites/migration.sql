-- One author on several sites: each site's author stays its own row, and the joined ones point at the one shown.
ALTER TABLE "Author" ADD COLUMN "mainId" TEXT;
-- Authors an admin said aren't this one, so they aren't suggested again.
ALTER TABLE "Author" ADD COLUMN "notSameIds" TEXT[] DEFAULT ARRAY[]::TEXT[];

CREATE INDEX "Author_mainId_idx" ON "Author"("mainId");

ALTER TABLE "Author" ADD CONSTRAINT "Author_mainId_fkey" FOREIGN KEY ("mainId") REFERENCES "Author"("id") ON DELETE SET NULL ON UPDATE CASCADE;
