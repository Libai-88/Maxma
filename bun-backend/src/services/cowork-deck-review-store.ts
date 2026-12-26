import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Database } from "bun:sqlite";
import { CoworkConflictError, CoworkNotFoundError, CoworkValidationError } from "./cowork-errors";
import { coworkArtifactSnapshotPath, coworkTaskRoot, sha256File } from "./cowork-store-support";
import type { CoworkStore } from "./cowork-store";
import type { CoworkArtifact, CoworkDeckReview, CoworkTask } from "./cowork-store-types";

const DECK_ARTIFACT_NAME = '演示文稿.pptx';

export interface DeckReviewSource {
  sessionId: string;
  deckId: string;
}

export interface DeckReviewRevision extends DeckReviewSource {
  revision: number;
}

const REVIEW_FIELDS = `SELECT s.*, a.version AS artifact_version, t.status AS task_status
  FROM cowork_deck_submissions s
  JOIN cowork_artifacts a ON a.id = s.artifact_id
  JOIN cowork_tasks t ON t.id = s.task_id`;

export class CoworkDeckReviewStore {
  constructor(
    private readonly db: Database,
    private readonly tasks: Pick<CoworkStore, 'getTask' | 'createTask' | 'addArtifact' | 'transitionTask' | 'appendEvent'>,
    private readonly atomic: <T>(work: () => T) => T,
  ) {}

  forTask(taskId: string): CoworkDeckReview | null {
    return this.db.query(`${REVIEW_FIELDS} WHERE s.task_id = ? ORDER BY s.deck_revision DESC LIMIT 1`)
      .get(taskId) as CoworkDeckReview | null;
  }

  forSource({ sessionId, deckId }: DeckReviewSource): CoworkDeckReview | null {
    return this.db.query(`${REVIEW_FIELDS} WHERE s.source_session_id = ? AND s.deck_id = ? ORDER BY s.deck_revision DESC LIMIT 1`)
      .get(sessionId, deckId) as CoworkDeckReview | null;
  }

  checkSubmission(source: DeckReviewRevision): { existing: CoworkDeckReview | null; returned: CoworkDeckReview | null } {
    const existing = this.db.query(`${REVIEW_FIELDS} WHERE s.source_session_id = ? AND s.deck_id = ? AND s.deck_revision = ?`)
      .get(source.sessionId, source.deckId, source.revision) as CoworkDeckReview | null;
    if (existing) return { existing, returned: null };
    const latest = this.forSource(source);
    if (!latest) return { existing: null, returned: null };
    if (source.revision <= latest.deck_revision) throw new CoworkConflictError("请选择比上次送审更新的文稿修订");
    if (latest.task_status !== 'review') return { existing: null, returned: null };
    if (latest.state !== 'returned') throw new CoworkConflictError("已有一版演示待验收，请先验收或退回");
    return { existing: null, returned: latest };
  }

  submit(source: DeckReviewRevision, title: string, workspace: string, bytes: Uint8Array): CoworkDeckReview {
    let newTaskId: string | undefined;
    let artifact: CoworkArtifact | undefined;
    let prepared: string | undefined;
    try {
      return this.atomic(() => {
        const { existing, returned } = this.checkSubmission(source);
        if (existing) return existing;
        const task = returned ? this.tasks.getTask(returned.task_id) : this.tasks.createTask({
          title, objective: "验收工作台演示文稿", workspace_root: workspace,
          initialStatus: 'review', permission_mode: 'ask', data_policy: 'local_only',
        });
        if (!returned) newTaskId = task.id;
        prepared = path.join(task.staging_root, `${randomUUID()}.tmp`);
        fs.writeFileSync(prepared, bytes, { flag: 'wx' });
        artifact = this.tasks.addArtifact({
          taskId: task.id, runId: null, kind: 'pptx',
          path: path.join(task.staging_root, DECK_ARTIFACT_NAME), preparedFile: prepared,
        });
        this.db.query(`INSERT INTO cowork_deck_submissions
          (artifact_id, task_id, source_session_id, deck_id, deck_revision, state) VALUES (?, ?, ?, ?, ?, 'pending')`)
          .run(artifact.id, task.id, source.sessionId, source.deckId, source.revision);
        this.db.query("UPDATE cowork_tasks SET updated_at = ? WHERE id = ?").run(artifact.created_at, task.id);
        this.tasks.appendEvent(task.id, null, 'cowork.deck.submitted', {
          artifact_id: artifact.id, version: artifact.version, deck_revision: source.revision,
        });
        return this.forTask(task.id)!;
      });
    } catch (error) {
      if (artifact) removeTemporary(coworkArtifactSnapshotPath(artifact.task_id, artifact.id, artifact.path));
      if (newTaskId) {
        try { fs.rmSync(path.join(coworkTaskRoot(), newTaskId), { force: true, recursive: true }); } catch { /* best effort */ }
      }
      throw error;
    } finally {
      if (prepared) removeTemporary(prepared);
    }
  }

  private pendingReview(taskId: string, artifactId: string): CoworkDeckReview {
    this.tasks.getTask(taskId);
    const review = this.forTask(taskId);
    if (!review) throw new CoworkNotFoundError("任务没有待验收的演示文稿");
    if (review.task_status !== 'review' || review.state !== 'pending' || review.artifact_id !== artifactId) {
      throw new CoworkConflictError("演示的待验收版本已变化，请刷新任务详情");
    }
    return review;
  }

  returnForChanges(taskId: string, artifactId: string, reason: string): CoworkDeckReview {
    if (!reason || reason.length > 2000) throw new CoworkValidationError("请输入 1 至 2000 字的修改意见");
    return this.atomic(() => {
      this.pendingReview(taskId, artifactId);
      this.db.query("UPDATE cowork_deck_submissions SET state = 'returned', return_reason = ? WHERE artifact_id = ?")
        .run(reason, artifactId);
      this.tasks.transitionTask(taskId, 'review');
      this.tasks.appendEvent(taskId, null, 'cowork.deck.returned', { artifact_id: artifactId });
      return this.forTask(taskId)!;
    });
  }

  accept(taskId: string, artifactId: string): CoworkTask {
    return this.atomic(() => {
      const review = this.pendingReview(taskId, artifactId);
      const artifact = this.db.query('SELECT path, sha256 FROM cowork_artifacts WHERE id = ? AND task_id = ?')
        .get(artifactId, taskId) as Pick<CoworkArtifact, 'path' | 'sha256'>;
      const snapshot = coworkArtifactSnapshotPath(taskId, artifactId, artifact.path);
      if (!fs.statSync(snapshot, { throwIfNoEntry: false })?.isFile()) {
        throw new CoworkConflictError("本次提交的演示文件不可用");
      }
      if (sha256File(snapshot) !== artifact.sha256) throw new CoworkConflictError('本次提交的演示文件校验失败');
      this.db.query("UPDATE cowork_deck_submissions SET state = 'accepted' WHERE artifact_id = ?").run(artifactId);
      const accepted = this.tasks.transitionTask(taskId, 'completed');
      this.tasks.appendEvent(taskId, null, 'cowork.task.completed', {
        message: "用户已验收演示文稿", artifact_id: artifactId, deck_revision: review.deck_revision, artifacts: 1,
      });
      return accepted;
    });
  }
}

function removeTemporary(file: string): void {
  try { fs.rmSync(file, { force: true }); } catch { /* best effort */ }
}
