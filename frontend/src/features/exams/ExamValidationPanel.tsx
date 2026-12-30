import { Link, useLocation } from 'react-router';
import type { components } from '../../api/types';
import { formatValidationMessage } from '../library/issueLabels';

type ExamValidationIssue = components['schemas']['ExamValidationIssue'];
type ExamValidationWarning = components['schemas']['ExamValidationWarning'];

export interface ValidationReportDisplay {
  valid?: boolean;
  blocking_issues: ExamValidationIssue[];
  warnings: ExamValidationWarning[];
}

function sanitizeReturnTo(target: string | undefined, bankId: string): string | null {
  if (!target || !target.startsWith('/') || target.startsWith('//')) return null;
  if (target === `/banks/${bankId}`) return null;
  return target;
}

export default function ExamValidationPanel({
  bankId,
  report,
  returnTo,
}: {
  bankId: string;
  report: ValidationReportDisplay | null;
  returnTo?: string;
}) {
  const location = useLocation();
  if (!report) return null;

  const fallbackReturnTo = /^\/exams\/[^/]+$/.test(location.pathname)
    ? `${location.pathname}?revalidate=1`
    : location.pathname;
  const safeReturnTo = sanitizeReturnTo(returnTo ?? fallbackReturnTo, bankId);
  const editQuestionHref = (questionId: string) =>
    `/banks/${bankId}?questionId=${questionId}${
      safeReturnTo ? `&returnTo=${encodeURIComponent(safeReturnTo)}` : ''
    }`;

  const hasBlocking = report.blocking_issues.length > 0;
  const hasWarnings = report.warnings.length > 0;

  if (!hasBlocking && !hasWarnings) {
    return (
      <div className="notice success" role="status">
        <span>Đề hợp lệ, không có lỗi chặn công bố.</span>
      </div>
    );
  }

  const groupedBlocking = report.blocking_issues.filter(
    (issue, index, all) =>
      !issue.question_id || all.findIndex((other) => other.question_id === issue.question_id) === index,
  );

  const groupedWarnings = report.warnings.filter(
    (warning, index, all) =>
      all.findIndex((other) => other.question_id === warning.question_id) === index,
  );

  return (
    <div className="stack-sm">
      {hasBlocking && (
        <div
          className="surface stack-sm validation-blocking"
          role="region"
          aria-label="Lỗi chặn công bố"
        >
          <h3>Lỗi chặn công bố ({report.blocking_issues.length})</h3>
          <ul className="validation-list">
            {groupedBlocking.map((issue, index) => (
              <li
                key={`${issue.code}-${issue.question_id ?? issue.chapter_id ?? index}`}
                className="validation-item"
              >
                <div className="stack-sm">
                  {issue.question_id && <strong>Câu {issue.source_number ?? '?'}</strong>}
                  {report.blocking_issues
                    .filter((other) =>
                      issue.question_id ? other.question_id === issue.question_id : other === issue,
                    )
                    .map((reason, reasonIndex) => (
                      <span key={reasonIndex}>{formatValidationMessage(reason)}</span>
                    ))}
                  {issue.available != null && issue.required != null && (
                    <span className="muted tabular">
                      Hiện có {issue.available} câu hợp lệ / Cần {issue.required} câu
                    </span>
                  )}
                </div>
                {issue.question_id && (
                  <Link to={editQuestionHref(issue.question_id)} className="btn btn-sm">
                    Mở câu để sửa
                  </Link>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {hasWarnings && (
        <div
          className="surface stack-sm validation-warnings"
          role="region"
          aria-label="Lưu ý khóa đảo lựa chọn"
        >
          <h3>Lưu ý khóa đảo lựa chọn ({report.warnings.length}, không chặn công bố)</h3>
          <ul className="validation-list">
            {groupedWarnings.map((warning, index) => (
              <li
                key={`${warning.code}-${warning.question_id}-${index}`}
                className="validation-item"
              >
                <div className="stack-sm">
                  <strong>{warning.source_number ? `Câu ${warning.source_number}` : 'Câu hỏi'}</strong>
                  {report.warnings
                    .filter((other) => other.question_id === warning.question_id)
                    .map((reason, reasonIndex) => (
                      <span key={reasonIndex}>
                        {formatValidationMessage(reason)}
                        {reason.reason ? `: ${reason.reason}` : ''}
                      </span>
                    ))}
                </div>
                {!report.blocking_issues.some((issue) => issue.question_id === warning.question_id) && (
                  <Link
                    to={editQuestionHref(warning.question_id)}
                    className="btn btn-sm"
                  >
                    Mở câu để sửa
                  </Link>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
