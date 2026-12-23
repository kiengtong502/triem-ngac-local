import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router';
import { afterEach, test, expect, vi } from 'vitest';
import ExamAnalytics from '../features/analytics/ExamAnalytics';
import ExamValidationPanel from '../features/exams/ExamValidationPanel';
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
test('analytics displays overview and refetches creator filter', async () => {
 const fetcher = vi.fn(async () => new Response(JSON.stringify({ exam_title:'Đề sử', total_attempts:3, completed_attempts:2, in_progress_attempts:1, average_score:8, highest_score:10, lowest_score:6, average_duration_seconds:60, attempts:[{id:'a',taker_label:'Lan',state:'submitted',score:8,duration_seconds:60}], chapter_stats:[{chapter_id:'c',chapter_title:'Lịch sử',seen_count:1,correct_count:1,wrong_count:0,unanswered_count:0,correct_rate:1}], question_stats:[{question_id:'q',chapter_title:'Lịch sử',source_number:'66',stem_preview:'Câu mẫu',seen_count:1,correct_count:1,wrong_count:0,unanswered_count:0,correct_rate:1,choice_distribution:[{choice_id:'uuid-choice',label:'B',content_preview:'Lựa chọn mẫu',is_correct:true,selected_count:1}]}] })));
 vi.stubGlobal('fetch',fetcher);
 render(<MemoryRouter initialEntries={['/exams/e/analytics']}><Routes><Route path="/exams/:examId/analytics" element={<ExamAnalytics/>}/></Routes></MemoryRouter>);
 expect(await screen.findByText('Đề sử')).toBeInTheDocument();
 expect(screen.getByText('Tổng lượt: 3')).toBeInTheDocument();
 expect(screen.getAllByText('100.0%')).toHaveLength(2);
 expect(screen.getByRole('link',{name:'Xem chi tiết'})).toHaveAttribute('href','/attempts/a/result');
 expect(screen.getByText(/Lựa chọn mẫu/)).toHaveTextContent(': 1');
 fireEvent.click(screen.getByLabelText('Bao gồm lượt tự làm của người tạo đề'));
 expect(await screen.findByText('Đề sử')).toBeInTheDocument();
 expect(fetcher.mock.calls.length).toBe(2);
 expect(fetcher.mock.calls[1]).toContain('/api/v1/exams/e/analytics?include_creator=false');
});
test('groups validation reasons under one question and edit link', () => {
 render(<MemoryRouter><ExamValidationPanel bankId="b" report={{blocking_issues:[{code:'missing_answer',message:'Chưa có đáp án',question_id:'q',source_number:'66'},{code:'insufficient_choices',message:'Thiếu lựa chọn',question_id:'q',source_number:'66'}],warnings:[]}}/></MemoryRouter>);
 expect(screen.getByText('Câu #66')).toBeInTheDocument();
 expect(screen.getByText('Chưa có đáp án')).toBeInTheDocument();
 expect(screen.getByText('Thiếu lựa chọn')).toBeInTheDocument();
 expect(screen.getAllByRole('link',{name:'Mở câu để sửa'})).toHaveLength(1);
});
