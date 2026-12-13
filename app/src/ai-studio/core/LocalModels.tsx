import { invoke } from '@tauri-apps/api/core';
import { useState, useEffect } from 'react';

export const trial = import.meta.env.MODE === 'studio-trial';
export const localBuild = import.meta.env.VITE_APP_LOCAL_AI === '1';
export const selectedModel = () => localStorage.getItem('studio.gguf') || 'Qwen3-4B';
export const vulkan = () =>
  localStorage.getItem('studio.device') === 'gpu' ||
  ((trial || localBuild) && !localStorage.getItem('studio.device'));
type Catalog = {
  path: string;
  progress: number;
  models: { name: string; size: number; installed: boolean; url: string }[];
};
export function LocalModels() {
  const [catalog, set] = useState<Catalog>();
  const [message, say] = useState('');
  const [busy, start] = useState('');
  const [model, choose] = useState(selectedModel);
  const [gpu, toggle] = useState(vulkan);
  const refresh = () =>
    invoke<Catalog>('local_catalog').then(set, () => say('데스크톱 앱에서 모델 폴더를 확인하세요.'));
  useEffect(() => {
    void refresh();
    if (busy) {
      const t = setInterval(refresh, 500);
      return () => clearInterval(t);
    }
  }, [busy]);
  function update(name: string, device: boolean) {
    choose(name);
    toggle(device);
    localStorage.setItem('studio.gguf', name);
    localStorage.setItem('studio.device', device ? 'gpu' : 'cpu');
    window.dispatchEvent(new Event('studio-model'));
  }
  async function run(name: string, action: string) {
    if (action === 'delete' && !confirm(name + ' 모델 파일을 삭제할까요?')) return;
    const id = crypto.randomUUID();
    start(id);
    say(name + ' · 처리 중…');
    try {
      const result = await invoke<string>('local_ai', { id, model: name, action, prompt: '', vulkan: false });
      say(result);
      if (action === 'install') update(name, gpu);
    } catch (e) {
      say(String(e));
    } finally {
      start('');
    }
  }
  return (
    <section>
      <p>
        텍스트 생성 · llama.cpp · API 키 없이 이 PC에서 실행합니다. 검색용 Potion, 이미지 생성, 음성 인식은
        별도 모델입니다.
      </p>
      <fieldset disabled={!!busy} style={{ border: '1px solid var(--line)', borderRadius: 10 }}>
        <legend>생성 모델 · Q4_K_M · Apache-2.0</legend>
        {catalog?.models.map((m) => (
          <div key={m.name} style={{ padding: '10px 0' }}>
            <div className="ais-row">
              <strong>{m.name}</strong> {(m.size / 1e9).toFixed(2)} GB
              {m.installed && (
                <>
                  <button
                    className={model === m.name ? 'ais-primary' : ''}
                    onClick={() => update(m.name, gpu)}
                  >
                    {model === m.name ? '선택됨' : '선택'}
                  </button>
                  <button onClick={() => run(m.name, 'verify')}>검증</button>
                  <button onClick={() => run(m.name, 'delete')}>삭제</button>
                </>
              )}
              <button onClick={() => run(m.name, 'install')}>
                {m.installed ? '다시 설치' : '다운로드 · 설치'}
              </button>
            </div>
            <details>
              <summary>Hugging Face · unsloth/{m.name}-GGUF</summary>
              <small style={{ overflowWrap: 'anywhere' }}>{m.url}</small>
            </details>
          </div>
        ))}
        <label>
          추론 장치{' '}
          <select value={gpu ? 'gpu' : 'cpu'} onChange={(e) => update(model, e.target.value === 'gpu')}>
            <option value="cpu">CPU</option>
            <option value="gpu">Vulkan GPU</option>
          </select>
        </label>
        <p>{catalog?.path}</p>
      </fieldset>
      <p role="status">
        {message}{' '}
        {busy && (
          <>
            <progress
              value={catalog?.progress || 0}
              max={catalog?.models.find((m) => message.startsWith(m.name))?.size}
            />{' '}
            {Math.floor((catalog?.progress || 0) / 1e6)} MB{' '}
            <button onClick={() => invoke('studio_cancel', { id: busy })}>취소</button>
          </>
        )}
      </p>
    </section>
  );
}
