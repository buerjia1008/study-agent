import type { Handlers } from "./util";
import { gradingActionHandlers } from "./grading-actions";
import { gradebookHandlers } from "./gradebook";
import { questionBankHandlers } from "./question-bank";

export const gradingHandlers: Handlers = {
  ...questionBankHandlers,
  ...gradingActionHandlers,
  ...gradebookHandlers,
};
