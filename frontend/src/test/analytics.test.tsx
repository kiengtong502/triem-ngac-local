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

test('analytics renders inline formula images + KaTeX and never exposes raw [[img:<uuid>]] tokens', async () => {
 const stemFormulaId = '11111111-2222-3333-4444-555555555555';
 const choiceFormulaId = '66666666-7777-8888-9999-aaaaaaaaaaaa';
 const orphanId = '99999999-9999-9999-9999-999999999999';
 vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
  exam_id: 'e',
  exam_title: 'Đề Toán',
  include_creator: true,
  total_attempts: 1,
  completed_attempts: 1,
  in_progress_attempts: 0,
  average_score: 10,
  highest_score: 10,
  lowest_score: 10,
  average_duration_seconds: 30,
  attempts: [],
  chapter_stats: [],
  question_stats: [{
   question_id: 'q1',
   chapter_id: 'c1',
   chapter_title: 'Giải tích',
   source_number: '12',
   stem_preview: 'Tính [biểu thức]',
   stem: [{ text: `Tính [[img:${stemFormulaId}|120]] và [[img:${orphanId}]] với $x > 0$`, bold: false, underline: false }],
   stem_images: [{ asset_id: stemFormulaId, alt: 'Công thức toán học' }],
   seen_count: 1,
   correct_count: 1,
   wrong_count: 0,
   unanswered_count: 0,
   correct_rate: 1,
   choice_distribution: [{
    choice_id: 'ch1',
    label: 'A',
    content_preview: '[biểu thức]',
    content: [{ text: `Kết quả [[img:${choiceFormulaId}]]`, bold: false, underline: false }],
    images: [{ asset_id: choiceFormulaId, alt: 'Công thức đáp án A' }],
    is_correct: true,
    selected_count: 1,
   }],
  }],
 }))));
 const { container } = render(
  <MemoryRouter initialEntries={['/exams/e/analytics']}>
   <Routes><Route path="/exams/:examId/analytics" element={<ExamAnalytics />} /></Routes>
  </MemoryRouter>,
 );
 expect(await screen.findByText('Đề Toán')).toBeInTheDocument();
 expect(container.textContent).not.toContain('[[img:');
 expect(container.textContent).not.toContain(stemFormulaId);
 expect(container.textContent).not.toContain(choiceFormulaId);
 expect(container.textContent).not.toContain(orphanId);
 expect(container.textContent).toContain('[biểu thức]');
 expect(container.querySelector('.math-inline .katex')).toBeTruthy();

 const stemImg = screen.getByAltText('Công thức toán học');
 expect(stemImg).toHaveAttribute('src', `/api/v1/images/${stemFormulaId}`);
 expect(stemImg.closest('.inline-question-image')).toHaveStyle('--inline-img-scale: 1.2');

 const choiceImg = screen.getByAltText('Công thức đáp án A');
 expect(choiceImg).toHaveAttribute('src', `/api/v1/images/${choiceFormulaId}`);
});
