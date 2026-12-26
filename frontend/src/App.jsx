import { useState } from 'react';
import './App.css';

const nodes = ['A', 'B', 'C', 'D', 'E'];

function Delivery({ delivery, expanded }) {
  return (
    <details open={expanded} className="delivery">
      <summary><strong>{delivery.route}</strong><span>{delivery.frames} кадрів</span></summary>
      <p className="ack">{delivery.ack}</p>
      <dl className="trace">
        {delivery.trace.map(([step, description]) => (
          <div key={step}><dt>{step}</dt><dd>{description}</dd></div>
        ))}
      </dl>
      <p className="hint">Шифротекст повідомлення</p>
      <code className="ciphertext">{delivery.ciphertext}</code>
      <p className="hint">Найбільший кадр · {delivery.maxBytes} байтів</p>
    </details>
  );
}

export default function App() {
  const [from, setFrom] = useState('A');
  const [to, setTo] = useState('E');
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);

  async function transmit(event) {
    event.preventDefault();
    setPending(true);
    setError('');
    setResult(null);
    const data = Object.fromEntries(new FormData(event.currentTarget));
    try {
      const response = await fetch('/api/message', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      });
      const report = await response.json();
      if (response.ok) setResult(report);
      else setError(report.error || 'Не вдалося передати повідомлення.');
    } catch {
      setError('З’єднання перервано. Повторіть спробу.');
    } finally {
      setPending(false);
    }
  }

  return (
    <main>
      <header>
        <h1>РГР · Захищений канал</h1>
        <p>Рукостискання й передавання даних у мережі з п’яти вузлів.</p>
      </header>
      <div className="workspace">
        <section className="controls" aria-labelledby="send-title">
          <h2 id="send-title">Передавання</h2>
          <div className="topology" role="img" aria-label="Зв’язки A–B, B–C, B–D і D–E">
            <span className="node a">A</span><span className="edge ab" />
            <span className="node b">B</span><span className="edge bd" />
            <span className="node d">D</span><span className="edge de" />
            <span className="node e">E</span><span className="edge bc" />
            <span className="node c">C</span>
          </div>
          <form onSubmit={transmit}>
            <fieldset disabled={pending}>
              <div className="node-selects">
                <label>
                  Від вузла
                  <select name="from" value={from} onChange={event => {
                    setFrom(event.target.value);
                    if (event.target.value === to) setTo('all');
                  }}>
                    {nodes.map(node => <option key={node}>{node}</option>)}
                  </select>
                </label>
                <label>
                  Кому
                  <select name="to" value={to} onChange={event => setTo(event.target.value)}>
                    {nodes.filter(node => node !== from).map(node => <option key={node}>{node}</option>)}
                    <option value="all">Усім</option>
                  </select>
                </label>
              </div>
              <label>
                Повідомлення
                <textarea name="message" defaultValue="Привіт із захищеного каналу!" maxLength={240} rows={3} required />
              </label>
              <button className="primary" type="submit">{pending ? 'Передаємо…' : 'Передати повідомлення'}</button>
            </fieldset>
          </form>
        </section>
        <section className="results" aria-labelledby="result-title" aria-busy={pending}>
          <h2 id="result-title">Результат</h2>
          <div aria-live="polite">
            {!result && !error && <p className="hint">{pending ? 'Узгоджуємо ключі й передаємо повідомлення…' : 'Тут будуть маршрут, кроки рукостискання і підтвердження доставки.'}</p>}
            {error && <p className="error">{error}</p>}
            {result && (
              <>
                <p className="result-meta">Доставок · {result.deliveries.length} <span>Ліміт кадру · {result.MTU} байтів</span></p>
                {result.deliveries.map(delivery => (
                  <Delivery key={delivery.route} delivery={delivery} expanded={result.deliveries.length === 1} />
                ))}
              </>
            )}
          </div>
        </section>
      </div>
    </main>
  );
}
