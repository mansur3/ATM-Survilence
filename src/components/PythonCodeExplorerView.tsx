import React, { useEffect, useState } from 'react';
import { Check, Copy, Download } from 'lucide-react';
import type { PythonArtifact } from '../types/surveillance';

export const PythonCodeExplorerView: React.FC = () => {
  const [files, setFiles] = useState<PythonArtifact[]>([]);
  const [selectedId, setSelectedId] = useState<string>('');
  const [copied, setCopied] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch('/api/python-files')
      .then((r) => r.json())
      .then((data) => {
        const list: PythonArtifact[] = data.files ?? [];
        setFiles(list);
        if (list.length > 0) setSelectedId(list[0].id);
      })
      .finally(() => setLoading(false));
  }, []);

  const activeFile = files.find((f) => f.id === selectedId) ?? files[0] ?? null;

  const handleCopy = async () => {
    if (!activeFile) return;
    try {
      await navigator.clipboard.writeText(activeFile.content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard blocked in sandbox fallback
    }
  };

  const handleDownload = () => {
    if (!activeFile) return;
    const blob = new Blob([activeFile.content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = activeFile.filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <section className="bg-white border border-slate-200 rounded-lg p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Production Python, FastAPI, OpenCV/YOLOv8 & Docker Stack
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Complete production source files located in <span className="font-mono">/python_suite/</span> ready to run with{' '}
              <span className="font-mono">docker compose up --build</span> or{' '}
              <span className="font-mono">python analytics/phase1_eda_scoring.py</span>.
            </p>
          </div>
          <span className="text-xs font-mono text-slate-500">{files.length} production artifacts</span>
        </div>
      </section>

      {loading ? (
        <div className="p-8 bg-white border border-slate-200 rounded-lg text-xs text-slate-500">
          Loading production Python artifacts...
        </div>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          {/* File Tree List */}
          <div className="xl:col-span-4 bg-white border border-slate-200 rounded-lg divide-y divide-slate-100 overflow-hidden">
            {files.map((f) => {
              const isSelected = activeFile?.id === f.id;
              return (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setSelectedId(f.id)}
                  className={`w-full text-left p-3.5 transition-colors ${
                    isSelected ? 'bg-slate-100' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-mono font-semibold text-slate-900">
                      {f.filename}
                    </span>
                    <span className="text-[11px] text-slate-500">{f.category}</span>
                  </div>
                  <p className="text-[11px] font-mono text-slate-400 mt-0.5 truncate">
                    {f.relativePath}
                  </p>
                  <p className="text-xs text-slate-600 mt-1.5 leading-snug">{f.summary}</p>
                </button>
              );
            })}
          </div>

          {/* Source Viewer */}
          <div className="xl:col-span-8 bg-slate-950 border border-slate-800 rounded-lg overflow-hidden">
            {activeFile && (
              <>
                <div className="px-4 py-3 bg-slate-900 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-mono font-semibold text-slate-100">
                      {activeFile.relativePath}
                    </div>
                    <div className="text-[11px] text-slate-400 mt-0.5">{activeFile.summary}</div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={handleCopy}
                      className="flex items-center gap-1.5 px-3 py-1.5 text-xs text-slate-200 bg-slate-800 hover:bg-slate-700 rounded transition-colors"
                    >
                      {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                      {copied ? 'Copied' : 'Copy'}
                    </button>
                    <button
                      type="button"
                      onClick={handleDownload}
                      className="flex items-center gap-1.5 px-3 py-1.5 text-xs text-white bg-[#1E3A5F] hover:bg-[#274B7A] rounded transition-colors"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Download
                    </button>
                  </div>
                </div>
                <pre className="p-4 text-xs font-mono text-slate-200 overflow-x-auto max-h-[640px] overflow-y-auto leading-relaxed">
                  <code>{activeFile.content}</code>
                </pre>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
