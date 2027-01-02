-- Several API tokens per user, each with a name, permissions and optionally an end date, instead of one on the user.
CREATE TABLE "ApiToken" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'other',
    "tokenHash" TEXT NOT NULL,
    "hint" TEXT NOT NULL,
    "mcpTools" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "restScopes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "expiresAt" TIMESTAMP(3),
    "lastUsedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ApiToken_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ApiToken_tokenHash_key" ON "ApiToken"("tokenHash");

CREATE INDEX "ApiToken_userId_idx" ON "ApiToken"("userId");

ALTER TABLE "ApiToken" ADD CONSTRAINT "ApiToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The token each user had keeps working, with the same permissions.
INSERT INTO "ApiToken" ("id", "userId", "name", "tokenHash", "hint", "mcpTools", "restScopes", "lastUsedAt", "createdAt")
SELECT
  'c' || substr(md5(random()::text || u."id"), 1, 24),
  u."id",
  'API token',
  u."apiTokenHash",
  COALESCE(u."apiTokenHint", ''),
  COALESCE(u."apiTokenMcpTools", ARRAY[]::TEXT[]),
  COALESCE(u."apiTokenRestScopes", ARRAY[]::TEXT[]),
  u."apiTokenLastUsedAt",
  COALESCE(u."apiTokenCreatedAt", CURRENT_TIMESTAMP)
FROM "User" u
WHERE u."apiTokenHash" IS NOT NULL;

DROP INDEX "User_apiTokenHash_key";

ALTER TABLE "User"
  DROP COLUMN "apiTokenHash",
  DROP COLUMN "apiTokenHint",
  DROP COLUMN "apiTokenCreatedAt",
  DROP COLUMN "apiTokenLastUsedAt",
  DROP COLUMN "apiTokenMcpTools",
  DROP COLUMN "apiTokenRestScopes";
