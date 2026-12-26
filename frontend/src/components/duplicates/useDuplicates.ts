import { useCallback, useEffect, useRef, useState } from "react";
import { UnauthorizedError } from "../../api/client";
import { type Print, PrintGoneError, type PrintDuplicates, printsApi } from "../../api/prints";

/** The user's other models that hold the same model files as the one shown. Only for their own model that no tool
 *  made: another person's, or a tool's, isn't theirs to merge. Asked again when its files change. */
export function useDuplicates(
  print: Pick<Print, "id" | "owner" | "tool_id" | "plates"> | null,
  onUnauthorized?: () => void,
) {
  const id = print && !print.owner && !print.tool_id ? print.id : null;
  const [found, setFound] = useState<PrintDuplicates | null>(null);
  // The latest request's number: an answer to an older one is dropped.
  const asked = useRef(0);
  const unauthorized = useRef(onUnauthorized);
  useEffect(() => {
    unauthorized.current = onUnauthorized;
  }, [onUnauthorized]);

  /** Asks again, and gives the answer: "gone" when the model is, so nothing here is about it any more, and null when no
   *  answer came or a later request took over. */
  const reload = useCallback(async (): Promise<PrintDuplicates | "gone" | null> => {
    if (!id) return null;
    const mine = ++asked.current;
    try {
      const next = await printsApi.getDuplicates(id);
      if (mine !== asked.current) return null;
      setFound(next);
      return next;
    } catch (err) {
      if (mine !== asked.current) return null;
      if (err instanceof PrintGoneError) {
        setFound(null);
        return "gone";
      }
      if (err instanceof UnauthorizedError) unauthorized.current?.();
      // Otherwise the badge just doesn't show: it's an extra, not something to raise an error over.
      else console.error(err);
      return null;
    }
  }, [id]);

  // A model's first answer; asking for the next model drops one still on its way for the last.
  const plates = print?.plates.map((plate) => plate.id).join();
  useEffect(() => {
    void reload();
    // `plates` is only there to ask again.
    // oxlint-disable-next-line react/exhaustive-effect-dependencies
  }, [reload, plates]);

  // The last model's answer is never the next one's.
  return { found: found && found.model.id === id ? found : null, reload };
}
