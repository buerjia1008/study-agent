import { all, parse, type Row } from "../core/db";
import { resultVisible } from "./questions";
import type { Handlers } from "./util";
import { round } from "./util";
import { gradingActionHandlers } from "./grading-actions";
import { gradebookHandlers } from "./gradebook";
import { questionBankHandlers } from "./question-bank";

const privacyHandlers: Handlers = {
  "knowledge.graph": async (u, p) => {
    const { courseHandlers } = await import("./courses");
    const graph: Row = await courseHandlers["knowledge.graph"](u, p);
    if (u.role !== "student") return graph;

    const courseId = String(p.course_id);
    const chapters = all("SELECT * FROM chapters WHERE course_id=?", [courseId]);
    const kps = all("SELECT * FROM knowledge_points WHERE course_id=?", [courseId]);
    const observations: { chapter: string; kp: string; value: number }[] = [];
    const attempts = all(
      `SELECT a.* FROM attempts a JOIN assessments s ON s.id=a.assessment_id
       WHERE s.course_id=? AND a.user_id=? AND a.status IN ('graded','submitted')`,
      [courseId, u.id],
    );
    const assessments = new Map(all("SELECT * FROM assessments WHERE course_id=?", [courseId]).map((a) => [a.id, a]));
    for (const attempt of attempts) {
      const assessment = assessments.get(attempt.assessment_id);
      if (!assessment || !resultVisible(u, "assessment", assessment, attempt)) continue;
      const qs = parse<Row[]>(assessment.questions_json, []);
      const grading = parse<Row>(attempt.grading_json, {});
      const results: Row[] = Array.isArray(grading?.items) ? grading.items : parse<Row[]>(attempt.results_json, []);
      for (const r of results) {
        if (r.score == null || (r.correct == null && r.source !== "manual")) continue;
        if (r.source === "pending" || r.source === "ai") continue;
        const q = qs.find((x) => x.id === r.question_id);
        if (q) observations.push({ chapter: q.chapter || "", kp: q.kp || "", value: r.max_score ? (100 * r.score) / r.max_score : 0 });
      }
    }
    const mastery = (items: typeof observations) =>
      items.length ? round(items.reduce((n, x) => n + x.value, 0) / items.length) : undefined;
    const nodes = (graph.nodes as Row[]).map((node) => {
      const { mastery: _previous, ...rest } = node;
      let value: number | undefined;
      if (node.type === "chapter") {
        const c = chapters.find((x) => x.id === node.id);
        if (c) value = mastery(observations.filter((o) => o.chapter === c.title));
      } else if (node.type === "knowledge") {
        const k = kps.find((x) => x.id === node.id);
        if (k) value = mastery(observations.filter((o) => o.kp === k.title));
      }
      return value === undefined ? rest : { ...rest, mastery: value };
    });
    return { ...graph, nodes };
  },
};

export const gradingHandlers: Handlers = {
  ...questionBankHandlers,
  ...gradingActionHandlers,
  ...gradebookHandlers,
  ...privacyHandlers,
};
