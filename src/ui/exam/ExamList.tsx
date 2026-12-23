import { EXAM_DISCLAIMER } from '../../config/site';
import { examPool, examsOf, type ExamRecord } from '../../game/exams';
import { catalogOf, examSimsOf } from '../../content/catalog';
import { extraSummary } from '../../content/summaries';
import { Button } from '../components/Button';
import { Card } from '../components/Card';
import { navigate } from '../router';
import { ExamHistory } from './ExamHistory';
import { durationFact } from './simParts';
import { useProgress, useRoadmap } from '../state';
import './examsim.css';
import './exam.css';

/** "Best 72% · last 64% · 1/3 passed", or "Not attempted yet". */
function recordLine(r: ExamRecord | undefined): string {
  return r ? `Best ${r.best}% · last ${r.last}% · ${r.passes}/${r.attempts} passed` : 'Not attempted yet';
}

/** "18 tasks · 2:00 hours · pass 66%". */
function factsLine(tasks: number, minutes: number, pass: number, questions = 0): string {
  const d = durationFact(minutes);
  return `${tasks} tasks${questions ? ` + ${questions} questions` : ''} · ${d.value} ${d.label} · pass ${pass}%`;
}

/** The exam simulators and practice exams of the active roadmap, with the learner's record on each. */
export function ExamList() {
  const { roadmap } = useRoadmap();
  const records = useProgress((p) => p.exams);
  const exams = examsOf(roadmap.id);
  const sims = examSimsOf(roadmap.id);
  return (
    <div className="ex-page">
      <p className="xs-eyebrow">Exam-style practice</p>
      <h1 className="xs-display">Exams</h1>
      <p className="ex-lead">
        Timed and scored like the hands-on certifications: no hints, no feedback until you finish, partial credit per task, and a report of
        your weak areas. Open at any time.
      </p>
      <p className="ex-disclaimer">{EXAM_DISCLAIMER}</p>
      {sims.length > 0 && (
        <section className="ex-section" aria-labelledby="ex-sims">
          <h2 id="ex-sims" className="ex-section__title">
            Exam simulators
          </h2>
          <p className="ex-section__lead">
            The closest thing to sitting the exam: one workstation with several clusters, nodes you can ssh to, new tasks that are not in the
            lessons, weighted scoring and the reference solution of every task at the end. Your sitting is saved in this browser.
          </p>
          <ul className="ex-cards">
            {sims.map((e) => {
              const r = records[e.id];
              return (
                <Card as="li" key={e.id} className="ex-card ex-card--sim">
                  <p className="xs-eyebrow">Simulator · modelled on {e.modelledOn}</p>
                  <h3 className="ex-card__title">{e.title}</h3>
                  <p className="ex-card__text">{extraSummary(e.id)}</p>
                  <p className="ex-card__facts">{factsLine(e.tasks, e.minutes, e.passPercent)}</p>
                  <p className="ex-card__record">{recordLine(r)}</p>
                  <ExamHistory record={r} passPercent={e.passPercent} />
                  <Button className="ex-card__go" onClick={() => navigate({ view: 'exam-sim', id: e.id })}>
                    {r ? 'Sit it again' : 'Open'}
                  </Button>
                </Card>
              );
            })}
          </ul>
        </section>
      )}
      <section className="ex-section" aria-labelledby="ex-practice">
        <h2 id="ex-practice" className="ex-section__title">
          Practice exams
        </h2>
        <p className="ex-section__lead">Shorter sittings drawn from the missions of each exam's roadmap: new tasks every time.</p>
        {!exams.length && <p className="ex-empty">The {roadmap.title} roadmap has no practice exams yet.</p>}
        <ul className="ex-cards">
          {exams.map((e) => {
            const r = records[e.id];
            const available = examPool(e, catalogOf(e.roadmap)).length;
            return (
              <Card as="li" key={e.id} className="ex-card">
                <p className="xs-eyebrow">Modelled on {e.modelledOn}</p>
                <h3 className="ex-card__title">{e.title}</h3>
                <p className="ex-card__text">{e.description}</p>
                <p className="ex-card__facts">{factsLine(Math.min(e.tasks, available), e.minutes, e.passPercent, e.questions)}</p>
                <p className="ex-card__record">{recordLine(r)}</p>
                <ExamHistory record={r} passPercent={e.passPercent} />
                <Button
                  variant={r ? 'secondary' : 'primary'}
                  className="ex-card__go"
                  disabled={!available}
                  onClick={() => navigate({ view: 'exams', examId: e.id })}
                >
                  {r ? 'Take it again' : 'Open'}
                </Button>
              </Card>
            );
          })}
        </ul>
      </section>
    </div>
  );
}
