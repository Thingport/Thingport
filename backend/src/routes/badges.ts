import { type Request, Router } from "express";
import { z } from "zod";
import { requireAuth } from "../auth";
import { asyncHandler } from "../utils/asyncHandler";
import { HttpError } from "../utils/fileUtils";
import { parseBody } from "../utils/validate";
import { unseenAchievements } from "../services/achievementService";
import { assertChatsOn, touchSeen, unreadSummary } from "../services/chatService";
import { countUnread } from "../services/notificationService";
import { getAchievementSettings } from "../services/settingsService";
import { toolStatus } from "../services/toolsService";

// What an open tab keeps asking for, in one request: the bell's and Chats' counts, the tools the sidebar lists and
// badges not shown yet. Each is also an endpoint of its own, which other apps and older web apps use.

const router = Router();

const BADGES = {
  notifications: async (req: Request) => ({ unread_count: await countUnread(req.userId!) }),
  chats: async (req: Request) => {
    await assertChatsOn();
    if (req.query.seen === "1") await touchSeen(req.userId!);
    return unreadSummary(req.userId!);
  },
  tools: (req: Request) => toolStatus({ id: req.userId!, role: req.userRole! }),
  achievements: async (req: Request) =>
    (await getAchievementSettings()).enabled ? unseenAchievements(req.userId!) : null,
};
type Badge = keyof typeof BADGES;
const names = Object.keys(BADGES) as [Badge, ...Badge[]];

const querySchema = z.object({
  of: z
    .string()
    .max(100)
    .transform((of) => of.split(","))
    .pipe(z.array(z.enum(names)).min(1)),
});

/** `of` names the ones wanted, separated by commas; `seen=1` says the user has Thingport in front of them. One that's
 *  switched off answers null; one that fails is left out, so the others still show. */
router.get(
  "/badges",
  requireAuth,
  asyncHandler(async (req, res) => {
    // A token may be kept from chats, and each of these has a scope on its own endpoint.
    if (req.viaApiToken) throw new HttpError(403, "API tokens read each of these from its own endpoint");
    const { of } = parseBody(querySchema, req.query);
    const answers = await Promise.all(
      [...new Set(of)].map(async (name) => {
        try {
          return [[name, await BADGES[name](req)]];
        } catch (err) {
          if (err instanceof HttpError && err.status === 404) return [[name, null]];
          console.error(`[badges] ${name}`, err);
          return [];
        }
      }),
    );
    res.set("Cache-Control", "no-store");
    res.json(Object.fromEntries(answers.flat()));
  }),
);

export default router;
