import {
  useCallback, useEffect, useRef, useState,
  type ChangeEvent, type FormEvent, type KeyboardEvent,
} from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api } from '../lib/api.js';
import { Icon } from '../design/index.js';
import { useFullAttention, usePhoneHead } from './phone.js';

/**
 * Client presentations inside the CRM (/v2/presentations).
 *
 * Mirrors homes.me/studio/presentations on the exact same backend: a broker
 * describes what a client needs in plain words, Claude on George's PC asks
 * clarifying questions before making assumptions, summarizes the deck for
 * approval, and builds the A4 landscape PDF with catalog figures, DLD sales
 * records, and the broker's name, photo, and contact details.
 */

interface PresentationMe {
  slug: string;
  name: string;
  title: string;
  email: string;
  photo: string;
  phone: string;
  whatsapp: string;
  number: string;
}

interface PresentationSummary {
  id: string;
  title: string;
  state: string;
  versions: number;
  updated: number;
}

interface PresentationLeadHint {
  id: string;
  name: string;
  project: string | null;
  budget: string | null;
  unitType: string | null;
  language: string | null;
}

interface PresentationHome {
  me: PresentationMe;
  ready: boolean;
  locked: boolean;
  pc: boolean;
  max: number;
  list: PresentationSummary[];
  lead?: PresentationLeadHint | null;
}

interface PresentationMessage {
  role: 'broker' | 'claude';
  kind: string;
  text: string;
  at: number;
  version: number | null;
}

interface PresentationVersion {
  n: number;
  at: number;
  pages: number | null;
  title: string;
  url: string;
}

interface PresentationConv {
  id: string;
  title: string;
  state: string;
  pc: boolean | null;
  updated: number;
  messages: PresentationMessage[];
  versions: PresentationVersion[];
  share: string | null;
}

const STARTER_EXAMPLES = [
  {
    label: '3 off-plan options for a buyer',
    prompt: 'Three 2-bedroom options under AED 2.8 million in Dubai Hills for a family, handover by 2028, with payment plans side by side.',
  },
  {
    label: 'Single-project pitch + payment plan',
    prompt: 'A focused presentation on Palm Central for an investor, with starting prices, payment schedule, and handover timeline.',
  },
  {
    label: 'Dubai community DLD sales report',
    prompt: 'Registered DLD villa sales report for Dubai Hills Estate over the last 6 months, with monthly medians and recent transactions.',
  },
] as const;

function formatDubaiTime(ms: number | null | undefined): string {
  if (!ms) return '';
  return new Date(ms).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'Asia/Dubai',
  });
}

function buildLeadPrompt(lead: PresentationLeadHint): string {
  const parts = [`Presentation for ${lead.name}`];
  if (lead.project) parts.push(`interested in ${lead.project}`);
  if (lead.unitType) parts.push(`${lead.unitType}`);
  if (lead.budget) parts.push(`budget ${lead.budget}`);
  if (lead.language && lead.language !== 'en') parts.push(`preferred language ${lead.language}`);
  return `${parts.join(', ')}. Include payment plans and compare suitable options.`;
}

function waitingCopy(conv: PresentationConv): string {
  if (conv.state === 'queued') {
    return conv.pc
      ? 'Sending to Claude...'
      : "George's PC is off right now. Your message is kept and will be answered as soon as it is back; you can close this page.";
  }
  if (conv.state === 'saving') return 'Saving the answer...';
  return 'Claude is working on it. Questions take about half a minute, a PDF a few minutes.';
}

export function V2Presentations() {
  const { id: routeId } = useParams<{ id?: string }>();
  const [searchParams] = useSearchParams();
  const leadParam = searchParams.get('lead');
  const navigate = useNavigate();

  const [home, setHome] = useState<PresentationHome | null>(null);
  const [conv, setConv] = useState<PresentationConv | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadErr, setLoadErr] = useState<string | null>(null);

  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const [phoneInput, setPhoneInput] = useState('');
  const [whatsappInput, setWhatsappInput] = useState('');
  const [savingMe, setSavingMe] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [sharingBusy, setSharingBusy] = useState(false);

  const [toast, setToast] = useState<{ msg: string; err: boolean } | null>(null);
  const toastTimer = useRef<number | null>(null);
  const threadEndRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const showToast = useCallback((msg: string, err = false) => {
    setToast({ msg, err });
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), err ? 6000 : 3000);
  }, []);

  useEffect(() => () => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
  }, []);

  const startFresh = useCallback(() => {
    setConfirmDelete(false);
    setConv(null);
    setDraft('');
    navigate('/v2/presentations');
  }, [navigate]);

  usePhoneHead({
    title: conv ? conv.title : 'Presentations',
    compact: Boolean(conv),
    action: { icon: 'plus', label: 'New presentation', onClick: startFresh },
  });
  useFullAttention(Boolean(conv));

  const fetchHome = useCallback(async (leadId?: string | null) => {
    const query = leadId ? `?lead=${encodeURIComponent(leadId)}` : '';
    const data = await api.get<PresentationHome>(`/api/v2/presentations${query}`);
    setHome(data);
    setPhoneInput(data.me.phone || '');
    setWhatsappInput(data.me.whatsapp || '');
    return data;
  }, []);

  /* Initial load & route switches between list and specific presentation. */
  useEffect(() => {
    let cancelled = false;
    setConfirmDelete(false);
    setLoading(true);
    setLoadErr(null);

    (async () => {
      try {
        const homePromise = fetchHome(leadParam);
        const convPromise = routeId
          ? api.get<PresentationConv>(`/api/v2/presentations/${routeId}`)
          : Promise.resolve(null);
        const [, loadedConv] = await Promise.all([homePromise, convPromise]);
        if (cancelled) return;
        setConv(loadedConv);
      } catch (err) {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : 'Could not load presentations.';
        if (routeId) {
          showToast(msg, true);
          setConv(null);
          navigate('/v2/presentations', { replace: true });
        } else {
          setLoadErr(msg);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [routeId, leadParam, fetchHome, navigate, showToast]);

  /* Scroll to newest turn when messages arrive or state enters working. */
  useEffect(() => {
    if (conv) {
      threadEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [conv?.id, conv?.messages.length, conv?.state]);

  /* Poll while a turn is queued, working, or saving on George's PC. */
  useEffect(() => {
    if (!conv || conv.state === 'idle') return undefined;
    const activeId = conv.id;
    const delay = conv.state === 'queued' && !conv.pc ? 15_000 : 3_000;
    const timer = window.setTimeout(async () => {
      try {
        const next = await api.get<PresentationConv>(`/api/v2/presentations/${activeId}`);
        setConv((prev) => {
          if (!prev || prev.id !== activeId) return prev;
          return next;
        });
        if (next.state === 'idle') {
          void fetchHome(leadParam);
        }
      } catch {
        /* Transient network hiccup; next effect cycle or manual refresh retries. */
      }
    }, delay);
    return () => window.clearTimeout(timer);
  }, [conv, fetchHome, leadParam]);

  const busy = Boolean(conv && conv.state !== 'idle') || sending;

  async function handleSend(e?: FormEvent) {
    if (e) e.preventDefault();
    const text = draft.trim();
    if (!text || busy || !home?.ready) return;
    setSending(true);
    try {
      const fresh = !conv;
      const updated = await api.post<PresentationConv>(
        fresh ? '/api/v2/presentations' : `/api/v2/presentations/${conv.id}/message`,
        { text },
      );
      setDraft('');
      setConv(updated);
      if (fresh) {
        await fetchHome(leadParam);
        navigate(`/v2/presentations/${updated.id}`, { replace: true });
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not send message.', true);
    } finally {
      setSending(false);
    }
  }

  function handleComposerKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void handleSend();
    }
  }

  async function handleSaveNumbers(e: FormEvent) {
    e.preventDefault();
    if (savingMe) return;
    setSavingMe(true);
    try {
      const saved = await api.post<{ ok: boolean; phone: string; whatsapp: string }>(
        '/api/v2/presentations/me',
        { phone: phoneInput, whatsapp: whatsappInput },
      );
      setHome((prev) => (prev
        ? { ...prev, me: { ...prev.me, phone: saved.phone, whatsapp: saved.whatsapp } }
        : prev));
      setPhoneInput(saved.phone);
      setWhatsappInput(saved.whatsapp);
      showToast('Saved.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not save numbers.', true);
    } finally {
      setSavingMe(false);
    }
  }

  async function handlePhotoUpload(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || uploadingPhoto) return;
    setUploadingPhoto(true);
    try {
      const saved = await api.upload<{ ok: boolean; photo: string }>('/api/v2/presentations/me/photo', file);
      setHome((prev) => (prev ? { ...prev, me: { ...prev.me, photo: saved.photo } } : prev));
      showToast('Photo saved.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not upload photo.', true);
    } finally {
      setUploadingPhoto(false);
    }
  }

  async function handleShare(enable: boolean) {
    if (!conv || sharingBusy) return;
    setSharingBusy(true);
    try {
      const updated = enable
        ? await api.post<PresentationConv>(`/api/v2/presentations/${conv.id}/share`, {})
        : await api.del<PresentationConv>(`/api/v2/presentations/${conv.id}/share`);
      setConv(updated);
      if (enable && updated.share) {
        try {
          await navigator.clipboard.writeText(updated.share);
          showToast('Client link ready and copied.');
        } catch {
          showToast('Client link ready.');
        }
      } else {
        showToast('Client link removed.');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not update client link.', true);
    } finally {
      setSharingBusy(false);
    }
  }

  async function handleCopyShare() {
    if (!conv?.share) return;
    try {
      await navigator.clipboard.writeText(conv.share);
      showToast('Link copied.');
    } catch {
      showToast('Select the link and copy it.', true);
    }
  }

  async function handleDelete() {
    if (!conv) return;
    try {
      await api.del(`/api/v2/presentations/${conv.id}`);
      setConfirmDelete(false);
      setConv(null);
      await fetchHome(leadParam);
      navigate('/v2/presentations', { replace: true });
      showToast('Presentation deleted.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not delete presentation.', true);
    }
  }

  function renderBrokerDetails() {
    if (!home) return null;
    const { me } = home;
    const missing = [
      !me.photo ? 'a photo' : '',
      !me.phone ? 'a phone number' : '',
      !me.whatsapp ? 'a WhatsApp number' : '',
    ].filter(Boolean);
    const subline = [me.title, me.number].filter(Boolean).join(' · ') || 'Property advisor';

    return (
      <details className="v2-pr-me" open={missing.length > 0 && !conv}>
        <summary>
          <span className="v2-pr-face">
            {me.photo ? (
              <img src={me.photo} alt="" width={44} height={44} />
            ) : (
              <Icon name="user" size={20} />
            )}
          </span>
          <span className="v2-pr-me-who">
            <strong>{me.name}</strong>
            <small>{subline}</small>
          </span>
          <span className={`v2-pr-me-note${missing.length ? ' is-missing' : ''}`}>
            {missing.length ? `Missing: ${missing.join(', ')}` : 'Your details are complete'}
          </span>
        </summary>

        <div className="v2-pr-me-body">
          <p className="v2-pr-me-copy">
            These go on the last page of every presentation. Your name and title come from your broker profile; you will be asked in the chat before a presentation goes out without a photo.
          </p>
          <form className="v2-pr-me-form" onSubmit={(ev) => void handleSaveNumbers(ev)}>
            <label className="v2-pr-me-field">
              <span>Phone</span>
              <input
                name="phone"
                type="tel"
                maxLength={24}
                value={phoneInput}
                onChange={(ev) => setPhoneInput(ev.target.value)}
                placeholder="+971 5x xxx xxxx"
              />
            </label>
            <label className="v2-pr-me-field">
              <span>WhatsApp</span>
              <input
                name="whatsapp"
                type="tel"
                maxLength={24}
                value={whatsappInput}
                onChange={(ev) => setWhatsappInput(ev.target.value)}
                placeholder="+971 5x xxx xxxx"
              />
            </label>
            <label className="v2-pr-me-field">
              <span>Email</span>
              <input value={me.email} disabled readOnly />
            </label>
            <button type="submit" className="d-btn" disabled={savingMe}>
              <Icon name="save" />
              {savingMe ? 'Saving...' : 'Save numbers'}
            </button>
            <label className="d-btn v2-pr-upload-label">
              <Icon name="camera" />
              {uploadingPhoto ? 'Uploading...' : (me.photo ? 'Change photo' : 'Add your photo')}
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp,image/avif"
                onChange={(ev) => void handlePhotoUpload(ev)}
                disabled={uploadingPhoto}
                hidden
              />
            </label>
          </form>
        </div>
      </details>
    );
  }

  if (loading && !home) {
    return (
      <div className="v2-pr-page">
        <div className="v2-pr-main">
          <p className="v2-pr-none">Loading presentations...</p>
        </div>
      </div>
    );
  }

  if (loadErr && !home) {
    return (
      <div className="v2-pr-page">
        <div className="v2-pr-main">
          <div className="v2-pr-notice is-err">{loadErr}</div>
        </div>
      </div>
    );
  }

  if (!home) return null;

  const placeholder = conv
    ? 'Answer the questions, or say what to change'
    : 'For example: three 2-bedroom options under AED 2.5 million in Dubai Hills for a family from Germany, handover by 2027, with the payment plans side by side.';

  return (
    <div className="v2-pr-page">
      <aside className="v2-pr-rail" aria-label="Saved presentations">
        <button
          type="button"
          className="d-btn d-primary v2-pr-new-btn"
          onClick={startFresh}
        >
          <Icon name="plus" />New presentation
        </button>

        <div className="v2-pr-rail-head">Your presentations</div>
        {home.list.length > 0 ? (
          <nav className="v2-pr-list">
            {home.list.map((item) => {
              const active = conv?.id === item.id || routeId === item.id;
              return (
                <Link
                  key={item.id}
                  to={`/v2/presentations/${item.id}`}
                  className={`v2-pr-item${active ? ' is-active' : ''}`}
                >
                  <span className="v2-pr-item-title">{item.title}</span>
                  <span className="v2-pr-item-meta">
                    {item.state !== 'idle' && (
                      <span className="v2-pr-dot-working" title="Working" />
                    )}
                    {item.versions > 0 && (
                      <b className="v2-pr-badge">{item.versions}</b>
                    )}
                  </span>
                </Link>
              );
            })}
          </nav>
        ) : (
          <p className="v2-pr-none">No presentations yet.</p>
        )}
      </aside>

      <section className="v2-pr-main">
        {conv ? (
          <div className="v2-pr-top">
            <h1>{conv.title}</h1>
            <div className="v2-pr-delete-bar">
              {confirmDelete ? (
                <>
                  <button type="button" className="d-btn d-danger d-solid" onClick={() => void handleDelete()}>
                    <Icon name="trash-2" />Confirm delete
                  </button>
                  <button type="button" className="d-btn" onClick={() => setConfirmDelete(false)}>
                    Cancel
                  </button>
                </>
              ) : (
                <button type="button" className="d-btn" onClick={() => setConfirmDelete(true)}>
                  <Icon name="trash-2" />Delete
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="v2-pr-top">
            <div>
              <h1 className="is-home-title">Presentations</h1>
              <p className="v2-pr-lede">
                Describe the presentation you need for a client in your own words. Claude asks about anything you left open, shows you what it will make, and builds the PDF with your name, photo and contact details once you say yes.
              </p>
            </div>
          </div>
        )}

        {home.locked && !conv ? (
          <>
            <div className="v2-pr-notice">
              <div>
                <strong>Not open for your account yet.</strong>{' '}
                Presentations open for every advisor when the company Claude API key is active on the presentation server. Your profile details below are already saved for your decks.
              </div>
            </div>
            {renderBrokerDetails()}
          </>
        ) : (
          <>
            {!home.ready && (
              <div className="v2-pr-notice is-err">
                Presentations are not connected on this server yet. Set WEBSITE_FORM_HMAC_SECRET to match Homes.me.
              </div>
            )}

            {home.ready && !home.pc && !conv && (
              <div className="v2-pr-notice is-warn">
                <span className="v2-pr-pill-warn">George&apos;s PC is off</span>
                <span>You can still send a request; it is answered automatically as soon as the PC is back.</span>
              </div>
            )}

            {!conv && home.lead && (
              <div className="v2-pr-lead-card">
                <div className="v2-pr-lead-info">
                  <strong>For {home.lead.name}</strong>
                  <span>
                    {[home.lead.project, home.lead.unitType, home.lead.budget].filter(Boolean).join(' · ') || 'Lead selected from CRM'}
                  </span>
                </div>
                <div className="v2-pr-lead-actions">
                  <button
                    type="button"
                    className="d-btn d-primary"
                    onClick={() => {
                      if (!home.lead) return;
                      setDraft(buildLeadPrompt(home.lead));
                      textareaRef.current?.focus();
                    }}
                  >
                    <Icon name="sparkles" />Use lead details
                  </button>
                  <Link to={`/v2/leads/${home.lead.id}`} className="d-btn">
                    Back to lead
                  </Link>
                </div>
              </div>
            )}

            {!conv && renderBrokerDetails()}

            {!conv && (
              <div className="v2-pr-starters" aria-label="Example prompts">
                {STARTER_EXAMPLES.map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    className="v2-pr-chip"
                    onClick={() => {
                      setDraft(item.prompt);
                      textareaRef.current?.focus();
                    }}
                  >
                    <Icon name="sparkles" size={14} />
                    {item.label}
                  </button>
                ))}
              </div>
            )}

            {conv && (
              <div className="v2-pr-thread">
                {conv.messages.map((m, idx) => {
                  const v = m.version ? conv.versions.find((x) => x.n === m.version) : undefined;
                  return (
                    <div
                      key={`${m.at}-${idx}`}
                      className={`v2-pr-msg ${m.role === 'broker' ? 'is-you' : 'is-ai'}${m.kind === 'error' ? ' is-err' : ''}`}
                    >
                      <p className="v2-pr-msg-text">{m.text}</p>
                      {v && (
                        <div className="v2-pr-pdf">
                          <strong>{v.title || 'Presentation'}</strong>
                          <small>
                            Version {v.n}{v.pages ? ` · ${v.pages} pages` : ''}
                          </small>
                          <div className="v2-pr-pdf-actions">
                            <a
                              className="d-btn d-primary"
                              href={v.url}
                              target="_blank"
                              rel="noopener noreferrer"
                            >
                              <Icon name="external-link" />Open PDF
                            </a>
                            <a className="d-btn" href={`${v.url}?download=1`}>
                              <Icon name="download" />Download
                            </a>
                          </div>
                        </div>
                      )}
                      <small className="v2-pr-msg-meta">
                        {m.role === 'broker' ? 'You' : 'Claude'} · {formatDubaiTime(m.at)}
                      </small>
                    </div>
                  );
                })}

                {conv.state !== 'idle' && (
                  <div className="v2-pr-msg is-ai is-wait">
                    <p className="v2-pr-msg-text">{waitingCopy(conv)}</p>
                  </div>
                )}
                <div ref={threadEndRef} />
              </div>
            )}

            {conv && conv.versions.length > 0 && (
              <div className="v2-pr-share">
                {conv.share ? (
                  <>
                    <p className="v2-pr-share-head">
                      <strong>Client link</strong>
                      <span>Always opens the newest version on Homes.me. Anyone with the link can open it.</span>
                    </p>
                    <div className="v2-pr-share-row">
                      <input
                        className="v2-pr-share-input"
                        readOnly
                        value={conv.share}
                        onFocus={(ev) => ev.currentTarget.select()}
                      />
                      <button type="button" className="d-btn d-primary" onClick={() => void handleCopyShare()}>
                        <Icon name="copy" />Copy
                      </button>
                      <button
                        type="button"
                        className="d-btn"
                        disabled={sharingBusy}
                        onClick={() => void handleShare(false)}
                      >
                        Remove link
                      </button>
                    </div>
                  </>
                ) : (
                  <div className="v2-pr-share-row">
                    <button
                      type="button"
                      className="d-btn"
                      disabled={sharingBusy}
                      onClick={() => void handleShare(true)}
                    >
                      <Icon name="link" />Get a link for your client
                    </button>
                    <span className="v2-pr-compose-hint">
                      Or download the PDF above and send it yourself.
                    </span>
                  </div>
                )}
              </div>
            )}

            <form className="v2-pr-compose" onSubmit={(ev) => void handleSend(ev)}>
              <textarea
                ref={textareaRef}
                name="text"
                rows={conv ? 3 : 6}
                maxLength={home.max || 4000}
                placeholder={placeholder}
                value={draft}
                onChange={(ev) => setDraft(ev.target.value)}
                onKeyDown={handleComposerKeyDown}
                disabled={busy || !home.ready}
                required
              />
              <div className="v2-pr-compose-foot">
                <button
                  type="submit"
                  className="d-btn d-primary"
                  disabled={busy || !home.ready || !draft.trim()}
                >
                  <Icon name="send" />
                  {sending ? 'Sending...' : (conv ? 'Send' : 'Start')}
                </button>
                <span className="v2-pr-compose-hint">
                  Enter sends, Shift+Enter starts a new line.
                </span>
              </div>
            </form>

            {conv && renderBrokerDetails()}
          </>
        )}
      </section>

      {toast && (
        <div className={`v2-pr-toast${toast.err ? ' is-err' : ''}`} role="status">
          {toast.msg}
        </div>
      )}
    </div>
  );
}
