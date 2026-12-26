import { Check, Clock, Crop, Link2, Plus, RefreshCw, Upload, X } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Link } from 'react-router';
import BrandMark from '../../components/BrandMark';
import { TextRuns, type TextRun } from '../library/TextRuns';

const EASE = [0.22, 1, 0.36, 1] as const;

type DemoTabId = 'raw' | 'clean' | 'quiz';

const DEMO_TABS: ReadonlyArray<{ id: DemoTabId; label: string }> = [
  { id: 'raw', label: 'Đề gốc' },
  { id: 'clean', label: 'Đã tách' },
  { id: 'quiz', label: 'Làm thử' },
];

const DEMO_CHOICES: ReadonlyArray<{
  key: 'A' | 'B' | 'C' | 'D';
  latex: string;
  isCorrect?: boolean;
}> = [
  { key: 'A', latex: '\\sqrt{2} - 1', isCorrect: true },
  { key: 'B', latex: '2\\sqrt{2} - 1' },
  { key: 'C', latex: '\\sqrt{2} + 1' },
  { key: 'D', latex: '1' },
];

const FAQS: ReadonlyArray<[question: string, answer: ReactNode]> = [
  [
    'Triếm Ngặc giúp tôi làm gì?',
    'Ứng dụng chuyển file câu hỏi trắc nghiệm (đã có câu và lựa chọn A/B/C/D) thành bộ câu hỏi để bạn kiểm tra đáp án, chỉnh ảnh, rồi tạo đề tự ôn. Không tự sinh câu hỏi từ tài liệu lý thuyết.',
  ],
  [
    'Tôi cần chuẩn bị tệp thế nào?',
    'Dùng Word .docx, PDF có lớp chữ, Markdown hoặc TXT; đánh số câu, nhãn A, B, C, D và ghi đáp án rõ ràng. Có thể nhập tệp đáp án riêng để ghép sau. Chưa hỗ trợ PDF scan và tệp .doc cũ.',
  ],
  [
    'Gõ công thức toán LaTeX thế nào?',
    <>
      Hỗ trợ LaTeX bằng <code>$...$</code> cùng dòng và <code>$$...$$</code> riêng dòng (ví dụ:{' '}
      <code>$\frac{'{a}'}{'{b}'}$</code>, <code>$\int_0^1 x^2\,dx$</code>,{' '}
      <code>$\sum_{'{i=1}'}^n$</code>). Công thức được hiển thị trực tiếp bằng KaTeX trong câu
      hỏi, đáp án và lời giải.
    </>,
  ],
  [
    'Ảnh trong tài liệu có bị mất không?',
    'Ảnh rõ vị trí được tự gắn vào câu hỏi. Ảnh chưa xác định được vị trí nằm trong khay chờ để bạn chọn câu đích, thêm mô tả hoặc bỏ qua. Với PDF, bạn có thể cắt vùng ảnh thủ công.',
  ],
  [
    'Ôn không lặp nghĩa là gì?',
    'Trong mỗi vòng ôn, hệ thống chỉ bốc các câu bạn chưa làm đúng hoặc chưa gặp, giúp bạn ôn hết bộ câu hỏi trước khi mở vòng mới.',
  ],
  [
    'Người làm bài có luôn xem được điểm không?',
    'Bạn tự chọn có hiện điểm, đáp án và lời giải khi cấu hình mỗi đề.',
  ],
];

const DEMO_RAW_RUNS: TextRun[] = [
  {
    text: 'Câu 12. Biết $(x; y)$ thỏa hệ\n$\\begin{cases} x + y = 2 \\\\ 2x - y = 1 \\end{cases}$\nTính $I = \\int_0^x \\frac{t}{\\sqrt{t^2 + y}}\\,dt$\nA. $\\sqrt{2} - 1$     B. $2\\sqrt{2} - 1$\nC. $\\sqrt{2} + 1$     D. $1$\nĐáp án: 12A',
    bold: false,
    underline: false,
  },
];

function MathExpr({ expr, display = false }: { expr: string; display?: boolean }) {
  const delimited = display ? `\\[${expr}\\]` : `$${expr}$`;
  return <TextRuns runs={[{ text: delimited, bold: false, underline: false }]} />;
}

interface CapabilityItem {
  num: string;
  title: string;
  description: string;
  actionLabel: string;
  actionTo: string;
  visual: React.JSX.Element;
}

const CAPABILITIES: ReadonlyArray<CapabilityItem> = [
  {
    num: '01',
    title: 'Công thức toán PDF tự cắt',
    description:
      'Tự gom phân số, căn thức, tích phân có cận, giới hạn, ma trận và hệ phương trình { thành ảnh inline ngay giữa câu.',
    actionLabel: 'Nhập tài liệu PDF',
    actionTo: '/import',
    visual: (
      <>
        <div className="home-cap-math-row">
          <MathExpr expr={'\\begin{cases} x + y = 2 \\\\ 2x - y = 1 \\end{cases}'} />
          <MathExpr expr={'\\lim_{x \\to 0} \\frac{\\sin x}{x} = 1'} />
        </div>
        <div className="home-cap-math-row">
          <MathExpr expr={'\\int_0^1 \\frac{t}{\\sqrt{t^2 + 1}}\\,dt'} />
          <MathExpr expr={'\\begin{pmatrix} 1 & 2 \\\\ 3 & 4 \\end{pmatrix}'} />
        </div>
      </>
    ),
  },
  {
    num: '02',
    title: 'Word .docx & Markdown',
    description:
      'Chuyển phương trình Word (OMML) sang LaTeX hiển thị bằng KaTeX, tự ghép bảng đáp án cuối tài liệu.',
    actionLabel: 'Tải tệp Word',
    actionTo: '/import',
    visual: (
      <>
        <div className="home-cap-math-row">
          <MathExpr expr={'x = \\frac{-b \\pm \\sqrt{\\Delta}}{2a}'} />
        </div>
        <div className="home-cap-keys" aria-label="Bảng đáp án tự ghép mẫu">
          <span className="home-cap-key-item">1A</span>
          <span className="home-cap-key-item">2C</span>
          <span className="home-cap-key-item">3B</span>
          <span className="home-cap-key-item">4D</span>
          <span className="home-cap-key-item">5A</span>
        </div>
      </>
    ),
  },
  {
    num: '03',
    title: 'Cắt và gắn ảnh trực quan',
    description:
      'Chọn vùng trực tiếp trên trang PDF hoặc tải ảnh từ máy, chỉnh kích thước và xem trước ngay trong câu hỏi.',
    actionLabel: 'Mở kho câu hỏi',
    actionTo: '/banks',
    visual: (
      <>
        <div className="home-cap-crop-box">
          <div className="home-cap-crop-row">
            <Crop size={18} strokeWidth={1.75} aria-hidden="true" />
            <span>Chọn vùng ảnh trực tiếp trên trang PDF</span>
          </div>
          <div className="home-cap-crop-row">
            <Upload size={18} strokeWidth={1.75} aria-hidden="true" />
            <span>Tải ảnh từ máy và xem trước trong câu hỏi</span>
          </div>
        </div>
        <div className="home-cap-scale" aria-hidden="true">
          <span>50%</span>
          <span className="home-cap-scale-track">
            <span className="home-cap-scale-fill" />
          </span>
          <span>200%</span>
        </div>
      </>
    ),
  },
  {
    num: '04',
    title: 'Tạo đề & ôn không lặp',
    description:
      'Bốc câu không lặp, ôn lại câu sai, hẹn giờ thi thử và chia sẻ qua link có kiểm soát quyền xem điểm.',
    actionLabel: 'Quản lý đề thi',
    actionTo: '/banks',
    visual: (
      <div className="home-cap-mode-list">
        <div className="home-cap-mode-row">
          <RefreshCw size={18} strokeWidth={1.75} aria-hidden="true" />
          <span>Ôn không lặp qua từng vòng</span>
        </div>
        <div className="home-cap-mode-row">
          <Clock size={18} strokeWidth={1.75} aria-hidden="true" />
          <span>Thi thử tính giờ và ôn câu sai</span>
        </div>
        <div className="home-cap-mode-row">
          <Link2 size={18} strokeWidth={1.75} aria-hidden="true" />
          <span>Link chia sẻ kiểm soát quyền xem điểm</span>
        </div>
      </div>
    ),
  },
];

function HomeFooter() {
  return (
    <div className="home-footer-wrap">
      <footer className="home-footer">
        <div className="home-footer-inner">
          <div className="home-footer-top">
            <div className="home-footer-brand">
              <div className="brand-link">
                <BrandMark />
                <strong>TRIẾM NGẶC</strong>
              </div>
              <p>Chuyển file câu hỏi trắc nghiệm thành kho câu hỏi và đề tự ôn.</p>
            </div>
            <a
              className="home-footer-github"
              href="https://github.com/kiengtong502/triem-ngac-web-app"
            >
              GitHub
            </a>
          </div>
          <div className="home-footer-bottom">
            <span>© {new Date().getFullYear()} Triếm Ngặc</span>
          </div>
        </div>
      </footer>
    </div>
  );
}

export default function HomePage(): React.JSX.Element {
  const reducedMotion = useReducedMotion();
  const [activeTab, setActiveTab] = useState<DemoTabId>('clean');
  const [pickedChoice, setPickedChoice] = useState<'A' | 'B' | 'C' | 'D' | null>(null);
  const [openFaq, setOpenFaq] = useState<number | null>(null);
  const faqButtonsRef = useRef<Array<HTMLButtonElement | null>>([]);
  const demoTabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const canObserve = typeof IntersectionObserver !== 'undefined';
  const revealInitial = !canObserve || reducedMotion ? false : { opacity: 0, y: 24 };
  const revealInView = canObserve ? { opacity: 1, y: 0 } : undefined;
  const revealDuration = !canObserve || reducedMotion ? 0 : 0.5;
  const tabTransition = reducedMotion
    ? { duration: 0 }
    : { duration: 0.28, ease: EASE };

  function handleDemoTabKeyDown(index: number, event: KeyboardEvent<HTMLButtonElement>) {
    if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const total = DEMO_TABS.length;
    const nextIndex =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? total - 1
          : (index + (event.key === 'ArrowRight' ? 1 : -1) + total) % total;
    setActiveTab(DEMO_TABS[nextIndex].id);
    demoTabRefs.current[nextIndex]?.focus();
  }

  function handleFaqKeyDown(index: number, event: KeyboardEvent<HTMLButtonElement>) {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const total = FAQS.length;
    const nextIndex =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? total - 1
          : (index + (event.key === 'ArrowDown' ? 1 : -1) + total) % total;
    faqButtonsRef.current[nextIndex]?.focus();
  }

  const isPickedCorrect = pickedChoice === 'A';

  return (
    <div className="home-page">
      <section className="home-band home-hero-band" aria-labelledby="home-title">
        <div className="home-inner home-hero">
          <div className="home-hero-copy">
            <h1 id="home-title">Chuyển đề trắc nghiệm thành kho câu hỏi sẵn sàng ôn tập.</h1>
            <p className="home-hero-lead">
              Nhập file trắc nghiệm (Word, PDF có chữ, Markdown/TXT); tự tách câu, cắt biểu thức và tạo đề tự ôn.
            </p>
            <div className="home-hero-actions">
              <Link className="btn btn-primary" to="/import">
                Bắt đầu từ tài liệu
              </Link>
              <Link className="btn" to="/banks">
                Mở kho câu hỏi
              </Link>
            </div>
          </div>

          <div className="home-demo">
            <div className="home-demo-tabs" role="tablist" aria-label="Xem thử quy trình tách câu hỏi">
              {DEMO_TABS.map((tab, index) => {
                const selected = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    ref={(node) => {
                      demoTabRefs.current[index] = node;
                    }}
                    type="button"
                    role="tab"
                    id={`demo-tab-${tab.id}`}
                    aria-selected={selected}
                    aria-controls={`demo-panel-${tab.id}`}
                    tabIndex={selected ? 0 : -1}
                    className="home-demo-tab"
                    onClick={() => setActiveTab(tab.id)}
                    onKeyDown={(event) => handleDemoTabKeyDown(index, event)}
                  >
                    {selected && (
                      <motion.span
                        layoutId="home-demo-tab-indicator"
                        className="home-demo-tab-indicator"
                        transition={tabTransition}
                        aria-hidden="true"
                      />
                    )}
                    <span className="home-demo-tab-label">{tab.label}</span>
                  </button>
                );
              })}
            </div>

            <div
              className="home-demo-panel"
              role="tabpanel"
              id={`demo-panel-${activeTab}`}
              aria-labelledby={`demo-tab-${activeTab}`}
            >
              <AnimatePresence mode="wait" initial={false}>
                {activeTab === 'raw' && (
                  <motion.div
                    key="raw"
                    className="home-demo-content"
                    initial={reducedMotion ? false : { opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={reducedMotion ? undefined : { opacity: 0, y: -6 }}
                    transition={{ duration: reducedMotion ? 0 : 0.2, ease: EASE }}
                  >
                    <div className="home-demo-raw">
                      <TextRuns runs={DEMO_RAW_RUNS} />
                    </div>
                  </motion.div>
                )}

                {activeTab === 'clean' && (
                  <motion.div
                    key="clean"
                    className="home-demo-content"
                    initial={reducedMotion ? false : { opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={reducedMotion ? undefined : { opacity: 0, y: -6 }}
                    transition={{ duration: reducedMotion ? 0 : 0.2, ease: EASE }}
                  >
                    <p className="home-demo-stem">
                      <span className="home-demo-qnum">Câu 12</span>
                      Biết <MathExpr expr={'(x; y)'} /> thỏa hệ{' '}
                      <MathExpr expr={'\\begin{cases} x + y = 2 \\\\ 2x - y = 1 \\end{cases}'} />,
                      tính <MathExpr expr={'I = \\int_0^x \\frac{t}{\\sqrt{t^2 + y}}\\,dt'} />.
                    </p>
                    <div className="home-demo-choices">
                      {DEMO_CHOICES.map((choice) => (
                        <div
                          key={choice.key}
                          className={`home-demo-choice${choice.isCorrect ? ' is-correct' : ''}`}
                        >
                          <span className="home-demo-choice-key">{choice.key}</span>
                          <span className="home-demo-choice-val">
                            <MathExpr expr={choice.latex} />
                          </span>
                          {choice.isCorrect && (
                            <span className="home-demo-choice-icon" aria-label="Đáp án đúng">
                              <Check size={15} strokeWidth={1.75} aria-hidden="true" />
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  </motion.div>
                )}

                {activeTab === 'quiz' && (
                  <motion.div
                    key="quiz"
                    className="home-demo-content"
                    initial={reducedMotion ? false : { opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={reducedMotion ? undefined : { opacity: 0, y: -6 }}
                    transition={{ duration: reducedMotion ? 0 : 0.2, ease: EASE }}
                  >
                    <p className="home-demo-stem">
                      <span className="home-demo-qnum">Câu 12</span>
                      Biết <MathExpr expr={'(x; y)'} /> thỏa hệ{' '}
                      <MathExpr expr={'\\begin{cases} x + y = 2 \\\\ 2x - y = 1 \\end{cases}'} />,
                      tính <MathExpr expr={'I = \\int_0^x \\frac{t}{\\sqrt{t^2 + y}}\\,dt'} />.
                    </p>
                    <div className="home-demo-choices">
                      {DEMO_CHOICES.map((choice) => {
                        const isSelected = pickedChoice === choice.key;
                        const stateClass =
                          pickedChoice === null
                            ? ''
                            : choice.isCorrect && (isSelected || !isPickedCorrect)
                              ? ' is-correct'
                              : isSelected && !choice.isCorrect
                                ? ' is-wrong'
                                : '';
                        return (
                          <button
                            key={choice.key}
                            type="button"
                            className={`home-demo-choice home-demo-choice-btn${stateClass}`}
                            aria-pressed={isSelected}
                            onClick={() => setPickedChoice(choice.key)}
                          >
                            <span className="home-demo-choice-key">{choice.key}</span>
                            <span className="home-demo-choice-val">
                              <MathExpr expr={choice.latex} />
                            </span>
                            {pickedChoice !== null && choice.isCorrect && (
                              <span className="home-demo-choice-icon" aria-hidden="true">
                                <Check size={15} strokeWidth={1.75} />
                              </span>
                            )}
                            {isSelected && !choice.isCorrect && (
                              <span className="home-demo-choice-icon" aria-hidden="true">
                                <X size={15} strokeWidth={1.75} />
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                    {pickedChoice !== null && (
                      <div
                        role="status"
                        className={`home-demo-feedback${isPickedCorrect ? ' is-correct' : ' is-wrong'}`}
                      >
                        <p>
                          {isPickedCorrect
                            ? 'Chính xác. Hệ cho x = 1, y = 1; đặt u = t² + 1 suy ra I = √2 − 1.'
                            : 'Chưa đúng. Đáp án đúng là A (hệ cho x = 1, y = 1 suy ra I = √2 − 1).'}
                        </p>
                        <button
                          type="button"
                          className="home-demo-reset"
                          onClick={() => setPickedChoice(null)}
                        >
                          Làm lại
                        </button>
                      </div>
                    )}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </div>
        </div>
      </section>

      <div className="home-wave" aria-hidden="true">
        <svg viewBox="0 0 1440 72" preserveAspectRatio="none" focusable="false">
          <path d="M0,0 C360,72 1080,72 1440,0 L1440,72 L0,72 Z" />
        </svg>
      </div>

      <section className="home-band home-showcase-band" aria-labelledby="capabilities-title">
        <div className="home-inner">
          <motion.div
            className="home-section-head"
            initial={revealInitial}
            whileInView={revealInView}
            viewport={{ once: true, amount: 'some' }}
            transition={{ duration: revealDuration, ease: EASE }}
          >
            <h2 id="capabilities-title">Làm gì được với Triếm Ngặc</h2>
          </motion.div>

          <div className="home-showcase-grid">
            {CAPABILITIES.map((item, idx) => (
              <motion.article
                key={item.num}
                className="home-cap-card"
                initial={revealInitial}
                whileInView={revealInView}
                viewport={{ once: true, amount: 'some' }}
                transition={{
                  duration: revealDuration,
                  delay: !canObserve || reducedMotion ? 0 : (idx % 2) * 0.08,
                  ease: EASE,
                }}
              >
                <div className="home-cap-visual">
                  <div className="home-cap-visual-inner">{item.visual}</div>
                </div>
                <motion.div
                  className="home-cap-rule"
                  initial={!canObserve || reducedMotion ? false : { scaleX: 0 }}
                  whileInView={canObserve ? { scaleX: 1 } : undefined}
                  viewport={{ once: true, amount: 'some' }}
                  transition={{ duration: !canObserve || reducedMotion ? 0 : 0.6, ease: EASE }}
                  aria-hidden="true"
                />
                <div className="home-cap-meta">
                  <h3>{item.title}</h3>
                  <span className="home-cap-num">{item.num}</span>
                </div>
                <p>{item.description}</p>
                <div className="home-cap-action">
                  <Link className="home-cap-pill" to={item.actionTo}>
                    {item.actionLabel}
                  </Link>
                </div>
              </motion.article>
            ))}
          </div>
        </div>
      </section>

      <section id="huong-dan" className="home-band home-guide-band" aria-labelledby="guide-title">
        <div className="home-inner home-guide-grid">
          <motion.div
            className="home-guide-col"
            initial={revealInitial}
            whileInView={revealInView}
            viewport={{ once: true, amount: 'some' }}
            transition={{ duration: revealDuration, ease: EASE }}
          >
            <h2 id="guide-title">Chuẩn bị file trắc nghiệm để dễ kiểm tra hơn</h2>
            <p>
              Đánh số câu, dùng nhãn A, B, C, D và ghi rõ đáp án hoặc bảng đáp án ở cuối đề.
            </p>
            <ul className="home-flat-list">
              <li>
                <strong>Word (.docx)</strong>
                <span>Chuyển OMML sang LaTeX và ghép bảng đáp án</span>
              </li>
              <li>
                <strong>PDF có lớp chữ</strong>
                <span>Tự cắt công thức toán và hỗ trợ cắt ảnh thủ công</span>
              </li>
              <li>
                <strong>Markdown và TXT</strong>
                <span>Nhận trực tiếp LaTeX và cú pháp câu hỏi gọn nhẹ</span>
              </li>
            </ul>
            <p className="home-guide-note">
              Chưa hỗ trợ PDF scan (chỉ có ảnh chụp trang) và tệp Word .doc đời cũ.
            </p>
          </motion.div>

          <motion.div
            className="home-guide-col"
            initial={revealInitial}
            whileInView={revealInView}
            viewport={{ once: true, amount: 'some' }}
            transition={{ duration: revealDuration, delay: !canObserve || reducedMotion ? 0 : 0.08, ease: EASE }}
          >
            <h2>Bộ câu hỏi khác đề thi thế nào?</h2>
            <p>
              Một bộ câu hỏi dùng lại được cho nhiều đề thi khác nhau mà không phải nhập lại từ đầu.
            </p>
            <ul className="home-flat-list">
              <li>
                <strong>Bộ câu hỏi</strong>
                <span>Lưu trữ, chỉnh sửa câu hỏi, đáp án và ảnh nội tuyến</span>
              </li>
              <li>
                <strong>Đề thi</strong>
                <span>Chọn nguồn câu, cách bốc, thời gian và quyền xem điểm</span>
              </li>
            </ul>
            <Link className="btn" to="/banks">
              Mở kho câu hỏi
            </Link>
          </motion.div>
        </div>
      </section>

      <section className="home-band home-faq-band" aria-labelledby="faq-title">
        <div className="home-inner home-faq-grid">
          <div className="home-faq-aside">
            <h2 id="faq-title">Câu hỏi thường gặp</h2>
            <p>Những điều cần biết trước khi nhập file câu hỏi đầu tiên.</p>
            <Link className="home-link-draw" to="/import">
              Bắt đầu nhập tài liệu
            </Link>
          </div>

          <div className="faq">
            {FAQS.map(([question, answer], index) => {
              const isOpen = openFaq === index;
              const buttonId = `faq-q-${index}`;
              const panelId = `faq-${index}`;
              return (
                <div
                  key={buttonId}
                  className="faq-item"
                  onMouseEnter={() => setOpenFaq(index)}
                  onMouseLeave={() => setOpenFaq((current) => (current === index ? null : current))}
                >
                  <h3 style={{ margin: 0 }}>
                    <button
                      ref={(node) => {
                        faqButtonsRef.current[index] = node;
                      }}
                      type="button"
                      id={buttonId}
                      className="faq-q"
                      aria-expanded={isOpen}
                      aria-controls={panelId}
                      onClick={() => setOpenFaq((current) => (current === index ? null : index))}
                      onKeyDown={(event) => handleFaqKeyDown(index, event)}
                    >
                      <span>{question}</span>
                      <span className="faq-plus">
                        <Plus size={14} strokeWidth={1.75} aria-hidden="true" />
                      </span>
                    </button>
                  </h3>
                  <div
                    id={panelId}
                    className={`faq-answer${isOpen ? ' open' : ''}`}
                    role="region"
                    aria-labelledby={buttonId}
                    inert={!isOpen}
                  >
                    <div>
                      <p>{answer}</p>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      <HomeFooter />
    </div>
  );
}
