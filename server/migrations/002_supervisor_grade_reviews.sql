-- 保留提交和审核的真实账号 ID。只在写入同账号审核时校验当时的实验主管角色，
-- 后续角色变更不影响历史审计记录。宿主在同一事务内替换原有的无条件限制。
CREATE OR REPLACE FUNCTION yz.check_supervisor_grade_review() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM yz.accounts
    WHERE id::text = NEW.reviewer_id AND status = 'active' AND 'reviewer' = ANY(roles)
    FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '同账号审核需已启用的实验主管角色'
      USING ERRCODE = '23514', CONSTRAINT = 'chk_yz_supervisor_grade_review';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER chk_yz_supervisor_grade_review
  BEFORE INSERT OR UPDATE OF reviewer_id, submitter_id ON yz.lab_grade_reviews
  FOR EACH ROW WHEN (NEW.reviewer_id = NEW.submitter_id)
  EXECUTE FUNCTION yz.check_supervisor_grade_review();

ALTER TABLE yz.lab_grade_reviews DROP CONSTRAINT IF EXISTS chk_yz_no_self_grade_review;
