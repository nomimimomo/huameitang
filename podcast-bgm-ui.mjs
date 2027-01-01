import { validateAudioSourceUrl, probePlaybackSupport, buildSafeExternalLinkProps } from './podcast-url.mjs';
import { createPodcastBgmStore, PODCAST_RATES } from './podcast-bgm-store.mjs';
import { createPodcastSearch } from './podcast-search.mjs';
import { createLocalAudioRegistry, LOCAL_AUDIO_ACCEPT, LEGACY_IOS_RISKY_EXTENSIONS, isSupportedLocalAudioFile, probeAudioDurations } from './local-audio-registry.mjs';
import { createBgmIdbStore, TOTAL_BGM_CAP } from './bgm-idb-store.mjs';
import { SLEEP_TIMER_PRESETS, createSleepTimer, probeWritableVolume } from './sleep-timer.mjs';
import { parseOpml, exportOpml, resolveOpmlFeeds } from './opml-rss-parser.mjs';
import { createChapterSeekController, loadEpisodeChapters, buildChapterImageProps } from './podcast-chapters.mjs';
import { translate } from './i18n.mjs';

function make(tag, text) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    return node;
}

function btn(label, onClick) {
    const node = make('button', label);
    node.type = 'button';
    node.className = 'menu_button';
    node.addEventListener('click', onClick);
    return node;
}

function formatTime(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return '--:--';
    const total = Math.floor(seconds);
    const hrs = Math.floor(total / 3600);
    const mins = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    const pad = n => String(n).padStart(2, '0');
    return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

const MODE_ORDER = ['list', 'single', 'shuffle'];
const MODE_KEYS = {
    list: 'hmt.media.modeList',
    single: 'hmt.media.modeSingle',
    shuffle: 'hmt.media.modeShuffle',
};
const PLATFORM_LABELS = {
    apple: 'Apple Podcasts',
    xiaoyuzhou: '小宇宙',
    ximalaya: '喜马拉雅',
    spotify: 'Spotify',
};
const URL_ERROR_KEYS = {
    INVALID_URL: 'hmt.media.errInvalidUrl',
    HTTPS_ONLY: 'hmt.media.errHttpsOnly',
    CREDENTIALS_FORBIDDEN: 'hmt.media.errCredentials',
    PRIVATE_HOST_BLOCKED: 'hmt.media.errPrivateHost',
    HLS_UNSUPPORTED: 'hmt.media.errHlsUnsupported',
    RSS_FEED: 'hmt.media.errExternalOnly',
    WEBPAGE_LINK: 'hmt.media.errExternalOnly',
    PLATFORM_PAGE: 'hmt.media.errExternalOnly',
};

export function mountPodcastBgm({
    podcastRoot,
    bgmRoot,
    audioHost,
    audioSession,
    setBookmarkHandler,
    confirmEndTogether,
    endTogether,
    onTrack,
    getLocaleCtx,
    store = createPodcastBgmStore(),
    podcastSearch = createPodcastSearch(),
    localRegistry = createLocalAudioRegistry(),
    bgmIdb = createBgmIdbStore(),
}) {
    const tr = (key, ...args) => translate(getLocaleCtx?.(), key, ...args);
    const audio = audioHost.audio;
    let disposed = false;
    let activeEpisodeId = null;
    let activeBgmId = null;
    let activeBgmExt = '';
    let lastRequestId = 0;
    let browsingPlaylistId = null;
    let playingPlaylistId = null;
    let pendingResumePos = null;
    let pendingSeekTargetId = null;
    let pendingRequestId = 0;
    let localSeq = 0;
    const localExts = new Map();
    const bgmMeta = new Map();
    let idbPlaybackUrl = '';
    const opmlRevokeTimers = new Map();
    let volumeWritable = false;
    void probeWritableVolume(audio).then(ok => {
        if (!disposed) volumeWritable = ok;
    });

    function releaseIdbPlaybackUrl() {
        if (!idbPlaybackUrl) return;
        const old = idbPlaybackUrl;
        idbPlaybackUrl = '';
        try { URL.revokeObjectURL(old); } catch {}
    }

    const onIdbPageHide = event => {
        if (!event?.persisted) releaseIdbPlaybackUrl();
    };
    window.addEventListener('pagehide', onIdbPageHide);

    // Initialize saved podcast rate preference into the audio session.
    const savedRate = store.getPodcastRate();
    audioSession?.setPodcastRate?.(savedRate);

    function cancelPendingResume() {
        pendingResumePos = null;
        pendingSeekTargetId = null;
        pendingRequestId = 0;
    }

    function formatRate(rate) {
        const r = Number.isFinite(rate) && rate > 0 ? rate : 1;
        return `${Number(r.toFixed(2))}x`;
    }

    // Podcast section
    const podcastStatus = make('p');
    podcastStatus.setAttribute('role', 'status');
    const podcastTitle = make('strong', tr('hmt.media.podcastIdle'));
    const podcastTime = make('small', '--:-- / --:--');
    const podcastSeek = make('input');
    podcastSeek.type = 'range';
    podcastSeek.min = '0';
    podcastSeek.max = '100';
    podcastSeek.value = '0';
    podcastSeek.disabled = true;
    podcastSeek.setAttribute('aria-label', tr('hmt.media.progress'));

    let isDraggingPodcastSeek = false;
    podcastSeek.addEventListener('pointerdown', () => { isDraggingPodcastSeek = true; });
    podcastSeek.addEventListener('pointerup', () => { isDraggingPodcastSeek = false; });
    podcastSeek.addEventListener('change', () => {
        isDraggingPodcastSeek = false;
        const st = audioSession?.getState();
        if (st?.owner === 'podcast' && st.streamKind === 'SEEKABLE_VOD' && Number.isFinite(audio.duration) && audio.duration > 0) {
            cancelPendingResume();
            audioSession.seekTo((Number(podcastSeek.value) / 100) * audio.duration);
        }
    });

    const podcastToggle = btn(tr('hmt.watch.play'), async () => {
        const st = audioSession?.getState();
        if (st?.owner !== 'podcast') {
            const first = store.listEpisodes().find(ep => ep.mode === 'direct');
            if (first) await playEpisode(first, false);
            return;
        }
        if (audio.paused || audio.ended) {
            audioSession.setPauseReason('NONE');
            try { await audio.play(); } catch (e) {
                podcastStatus.textContent = e?.name === 'NotAllowedError'
                    ? tr('hmt.watch.resume')
                    : tr('hmt.media.errLoadFailed');
            }
        } else {
            audioSession.setPauseReason('USER_PAUSE');
            audio.pause();
        }
    });

    const podcastBack = btn('-15s', () => { cancelPendingResume(); audioSession?.seekBy(-15); });
    const podcastFwd = btn('+30s', () => { cancelPendingResume(); audioSession?.seekBy(30); });
    const podcastStop = btn(tr('hmt.media.stop'), () => stopOwner('podcast'));
    const rateBtn = btn(formatRate(savedRate), () => {
        const current = store.getPodcastRate();
        const idx = PODCAST_RATES.indexOf(current);
        const next = PODCAST_RATES[(idx + 1) % PODCAST_RATES.length];
        store.setPodcastRate(next);
        audioSession?.setPodcastRate?.(next);
        const real = audioSession?.getState().owner === 'podcast'
            ? (audioSession.getState().playbackRate ?? next)
            : next;
        rateBtn.textContent = formatRate(real);
    });
    rateBtn.className = 'menu_button hmt-rate-btn';
    rateBtn.setAttribute('aria-label', tr('hmt.media.rateLabel'));
    podcastBack.disabled = true;
    podcastFwd.disabled = true;

    const sleepStatus = make('small', '');
    sleepStatus.setAttribute('role', 'status');
    const sleepRow = make('div');
    sleepRow.className = 'hmt-media-row hmt-sleep-row';
    const sleepTimer = createSleepTimer({
        audio,
        doc: document,
        isVolumeWritable: () => volumeWritable,
        onExpire: () => {
            audioSession?.setPauseReason?.('USER_PAUSE');
            syncUi();
        },
        onStateChange: st => renderSleepBar(st),
    });
    function renderSleepBar(st = sleepTimer.getState()) {
        if (st.mode === 'end_of_episode') {
            sleepStatus.textContent = tr('hmt.sleep.activeEnd');
        } else if (st.mode === 'time') {
            const mins = Math.max(1, Math.ceil((st.remainingMs ?? 0) / 60000));
            sleepStatus.textContent = tr('hmt.sleep.active', mins);
        } else {
            sleepStatus.textContent = '';
        }
    }
    sleepRow.append(
        ...SLEEP_TIMER_PRESETS.filter(m => m !== 45).map(m =>
            btn(`${m}m`, () => sleepTimer.setMinutes(m)),
        ),
        btn(tr('hmt.sleep.end'), () => sleepTimer.setEndOfEpisode()),
        btn(tr('hmt.sleep.off'), () => sleepTimer.cancel()),
    );
    renderSleepBar();

    const chaptersBox = make('details');
    chaptersBox.className = 'hmt-chapters';
    chaptersBox.hidden = true;
    const chaptersSummary = make('summary', tr('hmt.chapters.title'));
    const chaptersList = make('div');
    chaptersList.className = 'hmt-media-card';
    chaptersBox.append(chaptersSummary, chaptersList);
    let chapterRows = [];
    const chapterCtrl = createChapterSeekController({
        audio,
        chapters: [],
        onActiveChange: idx => {
            for (const [i, node] of Array.from(chaptersList.querySelectorAll('button[data-ch-idx]')).entries()) {
                node.setAttribute('aria-pressed', String(i === idx));
            }
        },
        onDriftHint: () => {
            podcastStatus.textContent = tr('hmt.chapters.drift');
        },
    });
    function renderChapters(rows = []) {
        chapterRows = rows;
        chapterCtrl.setChapters(rows);
        chaptersList.replaceChildren();
        chaptersBox.hidden = !rows.length;
        if (!rows.length) return;
        rows.forEach((ch, idx) => {
            const row = make('div');
            row.className = 'hmt-media-row';
            const jump = btn(`${formatTime(ch.startTime)} · ${ch.title}`, () => {
                cancelPendingResume();
                chapterCtrl.jumpTo(idx);
            });
            jump.dataset.chIdx = String(idx);
            jump.setAttribute('aria-pressed', String(chapterCtrl.getActiveIndex() === idx));
            row.append(jump);
            if (ch.img) {
                const imgBtn = btn(tr('hmt.chapters.cover'), () => {
                    const props = buildChapterImageProps(ch.img, { revealed: true });
                    if (!props) return;
                    const img = make('img');
                    img.src = props.src;
                    img.referrerPolicy = props.referrerpolicy;
                    img.loading = props.loading;
                    img.alt = ch.title;
                    imgBtn.replaceWith(img);
                });
                row.append(imgBtn);
            }
            chaptersList.append(row);
        });
    }

    const podcastCard = make('div');
    podcastCard.className = 'hmt-media-card';
    const podcastControls = make('div');
    podcastControls.className = 'hmt-media-row';
    podcastControls.append(podcastBack, podcastToggle, podcastFwd, rateBtn, podcastStop);
    podcastCard.append(podcastTitle, podcastTime, podcastSeek, podcastControls, sleepRow, sleepStatus, chaptersBox, podcastStatus);

    // Unified search or HTTPS link input (E1 + E2)
    const epTitleInput = make('input');
    epTitleInput.type = 'text';
    epTitleInput.placeholder = tr('hmt.media.titlePlaceholder');
    epTitleInput.setAttribute('aria-label', tr('hmt.media.titlePlaceholder'));
    const epQueryInput = make('input');
    epQueryInput.type = 'search';
    epQueryInput.placeholder = tr('hmt.media.searchOrUrl');
    epQueryInput.setAttribute('aria-label', tr('hmt.media.searchOrUrl'));
    const epForm = make('div');
    epForm.className = 'hmt-media-card';
    const epActions = make('div');
    epActions.className = 'hmt-media-row';
    const searchResultsBox = make('div');
    searchResultsBox.className = 'hmt-media-card hmt-search-results';
    searchResultsBox.hidden = true;
    const epList = make('div');
    epList.className = 'hmt-media-card';

    function renderSearchEpisodes(episodes, target) {
        for (const ep of episodes) {
            const card = make('div');
            card.className = 'hmt-media-card';
            const meta = [ep.showTitle, ep.durationMs ? formatTime(ep.durationMs / 1000) : ''].filter(Boolean).join(' · ');
            card.append(make('strong', ep.title));
            if (meta) card.append(make('small', meta));
            const row = make('div');
            row.className = 'hmt-media-row';
            if (ep.audioUrl) {
                row.append(
                    btn(tr('hmt.watch.play'), () => {
                        const saved = store.addEpisode({ title: ep.title, url: ep.audioUrl, mode: 'direct' });
                        renderEpisodes();
                        void playEpisode(saved, false);
                    }),
                    btn(tr('hmt.media.addToList'), () => {
                        store.addEpisode({ title: ep.title, url: ep.audioUrl, mode: 'direct' });
                        renderEpisodes();
                    }),
                );
            } else if (ep.viewUrl) {
                const link = createExternalLink(ep.viewUrl);
                if (link) card.append(link);
            }
            if (row.children.length) card.append(row);
            target.append(card);
        }
    }

    async function runSearch() {
        const term = epQueryInput.value.trim();
        if (!term) return;
        searchResultsBox.hidden = false;
        searchResultsBox.replaceChildren(make('small', tr('hmt.media.searching')));
        const res = await podcastSearch.search(term);
        if (disposed || res.stale) return;
        searchResultsBox.replaceChildren();
        if (!res.ok) {
            const msg = res.errorCode === 'RATE_LIMITED'
                ? tr('hmt.media.searchRateLimited')
                : tr('hmt.media.searchFailed');
            searchResultsBox.append(make('small', msg));
            return;
        }
        if (!res.shows.length && !res.episodes.length) {
            searchResultsBox.append(make('small', tr('hmt.media.searchEmpty')));
            return;
        }
        if (res.shows.length) {
            searchResultsBox.append(make('strong', tr('hmt.media.searchShows')));
            for (const show of res.shows.slice(0, 6)) {
                const showCard = make('div');
                showCard.className = 'hmt-media-card';
                showCard.append(make('strong', show.title + (show.artist ? ' · ' + show.artist : '')));
                const slot = make('div');
                slot.className = 'hmt-media-card';
                slot.hidden = true;
                showCard.append(btn(tr('hmt.media.expandEpisodes'), async () => {
                    if (!slot.hidden) { slot.hidden = true; return; }
                    slot.hidden = false;
                    slot.replaceChildren(make('small', tr('hmt.media.searching')));
                    const looked = await podcastSearch.lookupEpisodes(show.id);
                    if (disposed || looked.stale) return;
                    slot.replaceChildren();
                    if (!looked.ok) {
                        slot.append(make('small', looked.errorCode === 'RATE_LIMITED'
                            ? tr('hmt.media.searchRateLimited')
                            : tr('hmt.media.searchFailed')));
                        return;
                    }
                    if (!looked.episodes.length) {
                        slot.append(make('small', tr('hmt.media.searchEmpty')));
                        return;
                    }
                    renderSearchEpisodes(looked.episodes, slot);
                }), slot);
                searchResultsBox.append(showCard);
            }
        }
        if (res.episodes.length) {
            searchResultsBox.append(make('strong', tr('hmt.media.searchEpisodes')));
            renderSearchEpisodes(res.episodes, searchResultsBox);
        }
    }

    function addPodcastLink() {
        const check = validateAudioSourceUrl(epQueryInput.value);
        if (!check.ok) {
            podcastStatus.textContent = tr(URL_ERROR_KEYS[check.reason] ?? 'hmt.media.errInvalidUrl');
            return;
        }
        const support = probePlaybackSupport(check, audio);
        const mode = support.playable ? 'direct' : 'external';
        const label = check.platform && PLATFORM_LABELS[check.platform]
            ? PLATFORM_LABELS[check.platform]
            : check.hostname;
        const ep = store.addEpisode({
            title: epTitleInput.value || label,
            url: check.href,
            isSignedExpiring: check.isSignedExpiring,
            mode,
        });
        epTitleInput.value = '';
        epQueryInput.value = '';
        if (!support.playable) {
            podcastStatus.textContent = tr(URL_ERROR_KEYS[support.reason] ?? 'hmt.media.errHlsUnsupported');
        } else if (ep.ephemeral) {
            podcastStatus.textContent = tr('hmt.media.signedNotice');
        } else {
            podcastStatus.textContent = store.isDegraded() ? tr('hmt.media.degraded') : '';
        }
        renderEpisodes();
    }

    epQueryInput.addEventListener('keydown', e => {
        if (e.key !== 'Enter') return;
        if (/^https?:/i.test(epQueryInput.value.trim())) addPodcastLink();
        else void runSearch();
    });

    const opmlInput = make('input');
    opmlInput.type = 'file';
    opmlInput.accept = '.opml,.xml,text/xml,application/xml';
    opmlInput.hidden = true;
    opmlInput.setAttribute('aria-label', tr('hmt.opml.import'));
    opmlInput.addEventListener('change', async () => {
        const file = opmlInput.files?.[0];
        opmlInput.value = '';
        if (!file) return;
        try {
            const buf = await file.arrayBuffer();
            const feeds = parseOpml(buf);
            if (!feeds.length) {
                podcastStatus.textContent = tr('hmt.opml.failed');
                return;
            }
            const resolved = await resolveOpmlFeeds(feeds, {
                searchItunes: async feed => podcastSearch.search?.(feed.title, { country: 'cn' }),
                concurrency: 2,
            });
            if (disposed) return;
            let directCount = 0;
            let itunesCount = 0;
            let externalCount = 0;
            for (const entry of resolved) {
                if (entry.status === 'direct' && entry.episodes?.[0]?.audioUrl) {
                    directCount++;
                    store.addEpisode({ title: entry.episodes[0].title || entry.title, url: entry.episodes[0].audioUrl, mode: 'direct' });
                } else if (entry.status === 'itunes' && entry.episodes?.[0]?.audioUrl) {
                    itunesCount++;
                    store.addEpisode({ title: entry.episodes[0].title || entry.title, url: entry.episodes[0].audioUrl, mode: 'direct' });
                } else {
                    externalCount++;
                    const targetUrl = entry.htmlUrl || entry.xmlUrl;
                    if (targetUrl) {
                        store.addEpisode({ title: entry.title, url: targetUrl, mode: 'external', externalUrl: targetUrl });
                    }
                }
            }
            podcastStatus.textContent = tr('hmt.opml.result', directCount, itunesCount, externalCount);
            renderEpisodes();
        } catch {
            if (!disposed) podcastStatus.textContent = tr('hmt.opml.failed');
        }
    });
    const opmlRow = make('div');
    opmlRow.className = 'hmt-media-row';
    opmlRow.append(
        opmlInput,
        btn(tr('hmt.opml.import'), () => opmlInput.click()),
        btn(tr('hmt.opml.export'), () => {
            try {
                const feeds = store.listEpisodes()
                    .map(ep => ({ title: ep.title, xmlUrl: ep.url, htmlUrl: ep.externalUrl || ep.url }))
                    .filter(f => /^https?:/i.test(f.xmlUrl));
                const xml = exportOpml(feeds);
                const blob = new Blob([xml], { type: 'text/xml;charset=utf-8' });
                const url = URL.createObjectURL(blob);
                const a = make('a');
                a.href = url;
                a.download = 'huameitang-podcasts.opml';
                document.body?.appendChild(a);
                try { a.click(); } finally { a.remove?.(); }
                const timer = setTimeout(() => {
                    opmlRevokeTimers.delete(url);
                    try { URL.revokeObjectURL(url); } catch {}
                }, 60_000);
                opmlRevokeTimers.set(url, timer);
            } catch {
                podcastStatus.textContent = tr('hmt.opml.failed');
            }
        }),
    );

    epActions.append(
        btn(tr('hmt.media.search'), () => void runSearch()),
        btn(tr('hmt.media.addLink'), addPodcastLink),
    );
    epForm.append(epTitleInput, epQueryInput, epActions, searchResultsBox);
    podcastRoot.append(podcastCard, epForm, opmlRow, epList, btn(tr('hmt.media.clearPodcast'), () => {
        if (audioSession?.getState().owner === 'podcast') stopOwner('podcast');
        store.clearEpisodes();
        renderEpisodes();
    }));

    // BGM section (E4 + E5)
    const bgmStatus = make('p');
    bgmStatus.setAttribute('role', 'status');
    const bgmTitle = make('strong', tr('hmt.media.bgmIdle'));
    const bgmTime = make('small', '--:-- / --:--');
    const bgmSeek = make('input');
    bgmSeek.type = 'range';
    bgmSeek.min = '0';
    bgmSeek.max = '100';
    bgmSeek.value = '0';
    bgmSeek.disabled = true;
    bgmSeek.setAttribute('aria-label', tr('hmt.media.bgmProgress'));

    let isDraggingBgmSeek = false;
    bgmSeek.addEventListener('pointerdown', () => { isDraggingBgmSeek = true; });
    bgmSeek.addEventListener('pointerup', () => { isDraggingBgmSeek = false; });
    bgmSeek.addEventListener('change', () => {
        isDraggingBgmSeek = false;
        const st = audioSession?.getState();
        if (st?.owner === 'bgm' && st.streamKind === 'SEEKABLE_VOD' && Number.isFinite(audio.duration) && audio.duration > 0) {
            audioSession.seekTo((Number(bgmSeek.value) / 100) * audio.duration);
        }
    });

    const bgmModeBtn = btn(tr(MODE_KEYS[store.getBgmMode()]), () => {
        const currentIdx = MODE_ORDER.indexOf(store.getBgmMode());
        const nextMode = MODE_ORDER[(currentIdx + 1) % MODE_ORDER.length];
        store.setBgmMode(nextMode);
        bgmModeBtn.textContent = tr(MODE_KEYS[nextMode]);
    });
    const bgmToggle = btn(tr('hmt.watch.play'), async () => {
        const st = audioSession?.getState();
        if (st?.owner !== 'bgm') {
            const first = store.listBgm(browsingPlaylistId)[0];
            if (first) await playBgm(first, browsingPlaylistId);
            return;
        }
        if (audio.paused || audio.ended) {
            audioSession.setPauseReason('NONE');
            try { await audio.play(); } catch (e) {
                bgmStatus.textContent = e?.name === 'NotAllowedError'
                    ? tr('hmt.watch.resume')
                    : tr('hmt.media.errLoadFailed');
            }
        } else {
            audioSession.setPauseReason('USER_PAUSE');
            audio.pause();
        }
    });
    const bgmPrev = btn('⏮', () => {
        const prev = store.pickNextBgm(activeBgmId, -1, Math.random, playingPlaylistId);
        if (prev) void playBgm(prev, playingPlaylistId);
    });
    const bgmNext = btn('⏭', () => {
        const next = store.pickNextBgm(activeBgmId, 1, Math.random, playingPlaylistId);
        if (next) void playBgm(next, playingPlaylistId);
    });
    const bgmStop = btn(tr('hmt.media.stop'), () => stopOwner('bgm'));
    const bgmCard = make('div');
    bgmCard.className = 'hmt-media-card';
    const bgmControls = make('div');
    bgmControls.className = 'hmt-media-row';
    bgmControls.append(bgmPrev, bgmToggle, bgmNext, bgmStop);
    bgmCard.append(bgmTitle, bgmTime, bgmSeek, bgmControls, bgmModeBtn, bgmStatus);

    // Scene playlist bar (E5)
    const playlistBar = make('div');
    playlistBar.className = 'hmt-media-row hmt-playlist-bar';
    const playlistInput = make('input');
    playlistInput.type = 'text';
    playlistInput.placeholder = tr('hmt.media.playlistPlaceholder');
    playlistInput.setAttribute('aria-label', tr('hmt.media.playlistPlaceholder'));
    const playlistAddRow = make('div');
    playlistAddRow.className = 'hmt-media-row';
    playlistAddRow.append(playlistInput, btn(tr('hmt.media.newPlaylist'), () => {
        const created = store.createPlaylist(playlistInput.value);
        if (!created) return;
        playlistInput.value = '';
        browsingPlaylistId = created.id;
        renderPlaylists();
        renderBgm();
    }));

    // BGM add form + local file multi-select (E4)
    const bgmTitleInput = make('input');
    bgmTitleInput.type = 'text';
    bgmTitleInput.placeholder = tr('hmt.media.titlePlaceholder');
    bgmTitleInput.setAttribute('aria-label', tr('hmt.media.titlePlaceholder'));
    const bgmUrlInput = make('input');
    bgmUrlInput.type = 'url';
    bgmUrlInput.placeholder = tr('hmt.media.urlPlaceholder');
    bgmUrlInput.setAttribute('aria-label', tr('hmt.media.urlPlaceholder'));
    const localInput = make('input');
    localInput.type = 'file';
    localInput.multiple = true;
    localInput.accept = LOCAL_AUDIO_ACCEPT;
    localInput.hidden = true;
    localInput.setAttribute('aria-label', tr('hmt.media.importLocal'));
    const bgmStorageLabel = make('small', tr('hmt.media.storageUsage', '0.0', Math.round(TOTAL_BGM_CAP / 1048576)));
    async function refreshStorageLabel() {
        if (disposed) return;
        const bytes = await bgmIdb.getTotalBytes();
        if (disposed) return;
        bgmStorageLabel.textContent = tr('hmt.media.storageUsage', (bytes / 1048576).toFixed(1), Math.round(TOTAL_BGM_CAP / 1048576));
    }

    localInput.addEventListener('change', async () => {
        const files = localInput.files ? Array.from(localInput.files) : [];
        localInput.value = '';
        if (!files.length) return;
        const validFiles = [];
        const rejectedNames = [];
        for (const f of files) {
            if (isSupportedLocalAudioFile(f)) validFiles.push(f);
            else rejectedNames.push(f?.name || 'unknown');
        }
        const durations = await probeAudioDurations(validFiles, { concurrency: 2 });
        if (disposed) return;
        let savedCount = 0;
        let fallbackCount = 0;
        for (let i = 0; i < validFiles.length; i++) {
            const file = validFiles[i];
            const id = `loc_${Date.now().toString(36)}_${++localSeq}`;
            const title = file.name.replace(/\.[^.]+$/, '') || file.name;
            const dot = file.name.lastIndexOf('.');
            const ext = dot > 0 ? file.name.slice(dot).toLowerCase() : '';
            const duration = durations[i];
            let persisted = false;
            try {
                const buffer = await file.arrayBuffer();
                if (disposed) return;
                const saved = await bgmIdb.saveTrack({
                    id,
                    title,
                    name: file.name,
                    mimeType: file.type || 'audio/mpeg',
                    buffer,
                    duration,
                    playlistId: browsingPlaylistId,
                });
                if (saved.ok) {
                    persisted = true;
                    savedCount++;
                    localExts.set(id, ext);
                    bgmMeta.set(id, { size: saved.meta.size, duration: saved.meta.duration, ext });
                    store.addBgm({
                        id,
                        title: saved.meta.title,
                        url: 'idb:' + id,
                        kind: 'idb',
                        ephemeral: true,
                        playlistId: browsingPlaylistId,
                    });
                }
            } catch { /* Fall back to session-only registry below. */ }
            if (!persisted) {
                const reg = localRegistry.registerFile(id, file);
                if (reg.ok) {
                    fallbackCount++;
                    localExts.set(id, reg.ext);
                    bgmMeta.set(id, { size: file.size || 0, duration, ext: reg.ext });
                    store.addBgm({
                        id,
                        title,
                        url: reg.blobUrl,
                        kind: 'local',
                        ephemeral: true,
                        playlistId: browsingPlaylistId,
                    });
                } else {
                    rejectedNames.push(file.name);
                }
            }
        }
        const notes = [];
        if (savedCount) notes.push(tr('hmt.media.idbSaved', savedCount));
        if (fallbackCount) notes.push(tr('hmt.media.idbFallback', fallbackCount));
        if (rejectedNames.length) notes.push(tr('hmt.media.localRejected', rejectedNames.join(', ')));
        bgmStatus.textContent = notes.join(' · ');
        void refreshStorageLabel();
        renderBgm();
    });

    const bgmForm = make('div');
    bgmForm.className = 'hmt-media-card';
    const bgmAddRow = make('div');
    bgmAddRow.className = 'hmt-media-row';
    const bgmList = make('div');
    bgmList.className = 'hmt-media-card';

    const addBgmBtn = btn(tr('hmt.media.addBgm'), () => {
        const check = validateAudioSourceUrl(bgmUrlInput.value);
        if (!check.ok) {
            bgmStatus.textContent = tr(URL_ERROR_KEYS[check.reason] ?? 'hmt.media.errInvalidUrl');
            return;
        }
        const support = probePlaybackSupport(check, audio);
        if (!support.playable) {
            bgmStatus.textContent = tr(URL_ERROR_KEYS[support.reason] ?? 'hmt.media.errHlsUnsupported');
            return;
        }
        const item = store.addBgm({
            title: bgmTitleInput.value || check.hostname,
            url: check.href,
            isSignedExpiring: check.isSignedExpiring,
            kind: 'remote',
            playlistId: browsingPlaylistId,
        });
        bgmTitleInput.value = '';
        bgmUrlInput.value = '';
        bgmStatus.textContent = item.ephemeral
            ? tr('hmt.media.signedNotice')
            : (store.isDegraded() ? tr('hmt.media.degraded') : '');
        renderBgm();
    });

    bgmAddRow.append(addBgmBtn, btn(tr('hmt.media.importLocal'), () => localInput.click()));
    bgmForm.append(bgmTitleInput, bgmUrlInput, localInput, bgmAddRow, bgmStorageLabel);
    bgmRoot.append(bgmCard, playlistBar, playlistAddRow, bgmForm, bgmList, btn(tr('hmt.media.clearBgm'), () => {
        if (audioSession?.getState().owner === 'bgm') stopOwner('bgm');
        releaseIdbPlaybackUrl();
        localRegistry.revokeAll();
        localExts.clear();
        bgmMeta.clear();
        store.clearBgm();
        renderBgm();
    }), btn(tr('hmt.media.clearIdb'), async () => {
        if (audioSession?.getState().owner === 'bgm') stopOwner('bgm');
        releaseIdbPlaybackUrl();
        for (const item of store.listBgm()) {
            if (item.kind === 'idb') {
                store.removeBgm(item.id);
                bgmMeta.delete(item.id);
                localExts.delete(item.id);
            }
        }
        await bgmIdb.clearDatabase();
        void refreshStorageLabel();
        renderBgm();
    }));

    function stopOwner(owner) {
        if (owner === 'podcast' && activeEpisodeId && audioSession) {
            const st = audioSession.getState();
            if (st.owner === 'podcast' && st.canBookmark) {
                store.saveBookmark(activeEpisodeId, audio.currentTime, st.duration, { canBookmark: true });
            }
        }
        audio.pause();
        audio.removeAttribute('src');
        audio.load();
        releaseIdbPlaybackUrl();
        audioSession?.releaseOwner(owner);
        if (owner === 'podcast') {
            activeEpisodeId = null;
            cancelPendingResume();
            renderChapters([]);
            podcastTitle.textContent = tr('hmt.media.podcastIdle');
            podcastTime.textContent = '--:-- / --:--';
            podcastSeek.value = '0';
            podcastSeek.disabled = true;
            podcastBack.disabled = true;
            podcastFwd.disabled = true;
            podcastToggle.textContent = tr('hmt.watch.play');
            renderEpisodes();
        } else {
            activeBgmId = null;
            activeBgmExt = '';
            playingPlaylistId = null;
            bgmTitle.textContent = tr('hmt.media.bgmIdle');
            bgmTime.textContent = '--:-- / --:--';
            bgmSeek.value = '0';
            bgmSeek.disabled = true;
            bgmToggle.textContent = tr('hmt.watch.play');
        }
        onTrack?.({});
    }

    function ensureCanSwitch() {
        if (typeof confirmEndTogether === 'function' && !confirmEndTogether()) return false;
        endTogether?.();
        return true;
    }

    async function playEpisode(ep, fromStart = false) {
        if (disposed || !ep) return;
        const check = validateAudioSourceUrl(ep.url);
        if (!check.ok) {
            podcastStatus.textContent = tr(URL_ERROR_KEYS[check.reason] ?? 'hmt.media.errInvalidUrl');
            return;
        }
        const support = probePlaybackSupport(check, audio);
        if (!support.playable) {
            podcastStatus.textContent = tr(URL_ERROR_KEYS[support.reason] ?? 'hmt.media.errHlsUnsupported');
            return;
        }
        if (!ensureCanSwitch()) return;
        if (activeEpisodeId && activeEpisodeId !== ep.id && audioSession?.getState().owner === 'podcast') {
            const st = audioSession.getState();
            if (st.canBookmark) {
                store.saveBookmark(activeEpisodeId, audio.currentTime, st.duration, { canBookmark: true });
            }
        }
        if (fromStart) store.clearBookmark(ep.id);
        hostAudio.unlock();
        const resumePos = fromStart ? null : (store.getBookmark(ep.id) ? store.getResumePosition(ep.id) : null);
        const claim = audioSession?.claimOwner('podcast', {
            itemId: ep.id,
            title: ep.title,
            metadata: { title: ep.title, artist: tr('hmt.media.tabPodcast') },
            actions: {
                seekbackward: () => { cancelPendingResume(); audioSession?.seekBy(-15); },
                seekforward: () => { cancelPendingResume(); audioSession?.seekBy(30); },
                seekto: d => { cancelPendingResume(); audioSession?.seekTo(d?.seekTime); },
            },
            onYield: nextOwner => {
                if (nextOwner !== 'podcast') {
                    activeEpisodeId = null;
                    cancelPendingResume();
                    podcastToggle.textContent = tr('hmt.watch.play');
                }
            },
        });
        activeEpisodeId = ep.id;
        activeBgmId = null;
        activeBgmExt = '';
        lastRequestId = claim?.requestId ?? 0;
        pendingSeekTargetId = ep.id;
        pendingResumePos = resumePos;
        pendingRequestId = lastRequestId;
        rateBtn.textContent = formatRate(audioSession?.getState().playbackRate ?? store.getPodcastRate());
        podcastTitle.textContent = ep.title;
        podcastStatus.textContent = ep.ephemeral ? tr('hmt.media.signedNotice') : '';
        renderChapters([]);
        if (ep.chaptersUrl || ep.rssXml) {
            void loadEpisodeChapters({
                jsonUrl: ep.chaptersUrl,
                rssXml: ep.rssXml,
                duration: Number.isFinite(audio.duration) ? audio.duration : undefined,
            }).then(result => {
                if (!disposed && activeEpisodeId === ep.id && lastRequestId === (claim?.requestId ?? 0)) {
                    renderChapters(result.toc);
                }
            }).catch(() => {});
        }
        onTrack?.({ title: ep.title });
        audio.src = check.href;
        try {
            await audio.play();
        } catch (e) {
            if (claim && !claim.isCurrent()) return;
            podcastStatus.textContent = e?.name === 'NotAllowedError'
                ? tr('hmt.watch.resume')
                : tr('hmt.media.errLoadFailed');
        }
        renderEpisodes();
    }

    async function playBgm(item, playlistScope = browsingPlaylistId) {
        if (disposed || !item) return;
        let playHref = '';
        let createdIdbUrl = '';
        if (item.kind === 'local') {
            if (!localRegistry.isMintedBlobUrl(item.url)) {
                bgmStatus.textContent = tr('hmt.media.errInvalidUrl');
                return;
            }
            playHref = item.url;
        } else if (item.kind === 'idb') {
            if (!ensureCanSwitch()) return;
            const rec = await bgmIdb.getTrackBuffer(item.id);
            if (disposed || !rec?.buffer) {
                bgmStatus.textContent = tr('hmt.media.errLoadFailed');
                return;
            }
            try {
                createdIdbUrl = URL.createObjectURL(new Blob([rec.buffer], { type: rec.mimeType || 'audio/mpeg' }));
            } catch {
                bgmStatus.textContent = tr('hmt.media.errLoadFailed');
                return;
            }
            playHref = createdIdbUrl;
        } else {
            const check = validateAudioSourceUrl(item.url);
            if (!check.ok) {
                bgmStatus.textContent = tr(URL_ERROR_KEYS[check.reason] ?? 'hmt.media.errInvalidUrl');
                return;
            }
            const support = probePlaybackSupport(check, audio);
            if (!support.playable) {
                bgmStatus.textContent = tr(URL_ERROR_KEYS[support.reason] ?? 'hmt.media.errHlsUnsupported');
                return;
            }
            playHref = check.href;
        }
        if (item.kind !== 'idb' && !ensureCanSwitch()) return;
        releaseIdbPlaybackUrl();
        if (createdIdbUrl) idbPlaybackUrl = createdIdbUrl;
        hostAudio.unlock();
        const claim = audioSession?.claimOwner('bgm', {
            itemId: item.id,
            title: item.title,
            metadata: { title: item.title, artist: tr('hmt.media.tabBgm') },
            actions: {
                previoustrack: () => {
                    const prev = store.pickNextBgm(activeBgmId, -1, Math.random, playingPlaylistId);
                    if (prev) void playBgm(prev, playingPlaylistId);
                },
                nexttrack: () => {
                    const next = store.pickNextBgm(activeBgmId, 1, Math.random, playingPlaylistId);
                    if (next) void playBgm(next, playingPlaylistId);
                },
            },
            onYield: nextOwner => {
                if (nextOwner !== 'bgm') {
                    releaseIdbPlaybackUrl();
                    activeBgmId = null;
                    activeBgmExt = '';
                    bgmToggle.textContent = tr('hmt.watch.play');
                }
            },
        });
        activeBgmId = item.id;
        playingPlaylistId = playlistScope;
        activeBgmExt = (item.kind === 'local' || item.kind === 'idb') ? (localExts.get(item.id) ?? '') : '';
        activeEpisodeId = null;
        cancelPendingResume();
        lastRequestId = claim?.requestId ?? 0;
        bgmTitle.textContent = item.title;
        bgmStatus.textContent = item.kind === 'idb'
            ? tr('hmt.media.idbBadge')
            : item.kind === 'local'
                ? tr('hmt.media.localBadge')
                : (item.ephemeral ? tr('hmt.media.signedNotice') : '');
        onTrack?.({ title: item.title });
        audio.src = playHref;
        try {
            await audio.play();
        } catch (e) {
            if (claim && !claim.isCurrent()) return;
            bgmStatus.textContent = e?.name === 'NotAllowedError'
                ? tr('hmt.watch.resume')
                : tr('hmt.media.errLoadFailed');
        }
    }

    function createExternalLink(url) {
        const check = validateAudioSourceUrl(url);
        const props = buildSafeExternalLinkProps(url);
        if (!check.ok || !props) return null;
        const parts = [];
        if (check.platform && PLATFORM_LABELS[check.platform]) parts.push(PLATFORM_LABELS[check.platform]);
        if (check.isShortLink) parts.push(tr('hmt.media.platformShort'));
        const prefix = parts.length ? parts.join(' · ') + ' — ' : '';
        const link = make('a', prefix + tr('hmt.media.openExternal', props.hostname));
        link.href = props.href;
        link.target = props.target;
        link.rel = props.rel;
        link.referrerPolicy = props.referrerpolicy;
        link.className = 'hmt-media-link';
        return link;
    }

    function renderEpisodes() {
        epList.replaceChildren();
        const items = store.listEpisodes();
        if (!items.length) {
            epList.append(make('p', tr('hmt.media.emptyPodcast')));
            return;
        }
        for (const ep of items) {
            const card = make('div');
            card.className = 'hmt-media-card';
            const label = make('strong', ep.title + (ep.ephemeral ? ' · ' + tr('hmt.media.tempBadge') : ''));
            card.append(label);
            const row = make('div');
            row.className = 'hmt-media-row';
            if (ep.mode === 'external') {
                const link = createExternalLink(ep.url);
                if (link) card.append(link);
            } else {
                const bm = store.getBookmark(ep.id);
                if (bm) {
                    row.append(
                        btn(tr('hmt.media.resumeAt', formatTime(bm.position)), () => void playEpisode(ep, false)),
                        btn(tr('hmt.media.fromStart'), () => void playEpisode(ep, true)),
                    );
                } else {
                    row.append(btn(tr('hmt.watch.play'), () => void playEpisode(ep, false)));
                }
            }
            row.append(btn(tr('hmt.media.remove'), () => {
                if (activeEpisodeId === ep.id) stopOwner('podcast');
                store.removeEpisode(ep.id);
                renderEpisodes();
            }));
            card.append(row);
            epList.append(card);
        }
    }

    function renderPlaylists() {
        playlistBar.replaceChildren();
        const allBtn = btn(tr('hmt.media.allPlaylists'), () => {
            browsingPlaylistId = null;
            renderPlaylists();
            renderBgm();
        });
        allBtn.setAttribute('aria-pressed', String(browsingPlaylistId === null));
        playlistBar.append(allBtn);
        for (const pl of store.listPlaylists()) {
            const tab = btn(pl.name, () => {
                browsingPlaylistId = pl.id;
                renderPlaylists();
                renderBgm();
            });
            tab.setAttribute('aria-pressed', String(browsingPlaylistId === pl.id));
            playlistBar.append(tab);
        }
        if (browsingPlaylistId !== null) {
            playlistBar.append(btn(tr('hmt.media.deletePlaylist'), () => {
                const target = browsingPlaylistId;
                store.deletePlaylist(target);
                browsingPlaylistId = null;
                if (playingPlaylistId === target) playingPlaylistId = null;
                renderPlaylists();
                renderBgm();
            }));
        }
    }

    function renderBgm() {
        bgmList.replaceChildren();
        const items = store.listBgm(browsingPlaylistId);
        if (!items.length) {
            bgmList.append(make('p', tr('hmt.media.emptyBgm')));
            return;
        }
        const playlists = store.listPlaylists();
        items.forEach((item, idx) => {
            const card = make('div');
            card.className = 'hmt-media-card';
            const meta = bgmMeta.get(item.id);
            const badge = item.kind === 'idb'
                ? ' · ' + tr('hmt.media.idbBadge')
                : item.kind === 'local'
                    ? ' · ' + tr('hmt.media.localBadge')
                    : (item.ephemeral ? ' · ' + tr('hmt.media.tempBadge') : '');
            const durText = meta?.duration ? ' · ' + formatTime(meta.duration) : '';
            card.append(make('strong', item.title + durText + badge));
            if (playlists.length) {
                const sel = make('select');
                sel.setAttribute('aria-label', tr('hmt.media.playlistPlaceholder'));
                sel.append(new Option(tr('hmt.media.uncategorized'), ''));
                for (const pl of playlists) sel.append(new Option(pl.name, pl.id));
                sel.value = item.playlistId ?? '';
                sel.addEventListener('change', () => {
                    store.assignBgmPlaylist(item.id, sel.value || null);
                    if (item.kind === 'idb') void bgmIdb.assignTrackPlaylist(item.id, sel.value || null);
                    renderBgm();
                });
                card.append(sel);
            }
            const row = make('div');
            row.className = 'hmt-media-row';
            row.append(
                btn(tr('hmt.watch.play'), () => void playBgm(item, browsingPlaylistId)),
                btn(tr('hmt.media.rename'), () => {
                    const next = window.prompt(tr('hmt.media.renamePrompt'), item.title);
                    if (next == null || !next.trim()) return;
                    if (store.renameBgm(item.id, next)) {
                        if (item.kind === 'idb') void bgmIdb.renameTrack(item.id, next);
                        if (activeBgmId === item.id) bgmTitle.textContent = next.trim().slice(0, 120);
                        renderBgm();
                    }
                }),
                btn('↑', () => { if (store.moveBgm(item.id, -1)) renderBgm(); }),
                btn('↓', () => { if (store.moveBgm(item.id, 1)) renderBgm(); }),
                btn(tr('hmt.media.remove'), () => {
                    if (activeBgmId === item.id) stopOwner('bgm');
                    if (item.kind === 'local') { localRegistry.revoke(item.id); localExts.delete(item.id); }
                    if (item.kind === 'idb') {
                        localExts.delete(item.id);
                        bgmMeta.delete(item.id);
                        void bgmIdb.deleteTrack(item.id).then(() => refreshStorageLabel());
                    }
                    store.removeBgm(item.id);
                    if (activeBgmId && playingPlaylistId && !store.listBgm(playingPlaylistId).length) {
                        stopOwner('bgm');
                    }
                    renderBgm();
                }),
            );
            const upBtn = row.children[2];
            const downBtn = row.children[3];
            if (idx === 0) upBtn.disabled = true;
            if (idx === items.length - 1) downBtn.disabled = true;
            card.append(row);
            bgmList.append(card);
        });
    }

    function onBookmarkTick(info) {
        if (disposed || info.owner !== 'podcast' || !info.itemId) return;
        store.saveBookmark(info.itemId, info.position, info.duration, {
            canBookmark: info.canBookmark,
            ended: info.ended,
        });
        if (info.ended) renderEpisodes();
    }
    setBookmarkHandler?.(onBookmarkTick);

    function syncUi() {
        if (disposed) return;
        const st = audioSession?.getState();
        if (st?.owner === 'podcast') {
            podcastToggle.textContent = audio.paused || audio.ended ? tr('hmt.watch.play') : tr('hmt.watch.pause');
            rateBtn.textContent = formatRate(st.playbackRate ?? store.getPodcastRate());
            const seekable = st.streamKind === 'SEEKABLE_VOD' && Number.isFinite(audio.duration) && audio.duration > 0;
            podcastSeek.disabled = !seekable;
            podcastBack.disabled = !seekable;
            podcastFwd.disabled = !seekable;
            podcastTime.textContent = seekable
                ? `${formatTime(audio.currentTime)} / ${formatTime(audio.duration)}`
                : `${formatTime(audio.currentTime)} / --:--`;
            if (seekable && !isDraggingPodcastSeek) {
                podcastSeek.value = String(Math.min(100, Math.max(0, (audio.currentTime / audio.duration) * 100)));
            }
            if (st.streamKind === 'NON_SEEKABLE' && audio.readyState >= 1) {
                podcastStatus.textContent = tr('hmt.media.noSeekBookmark');
            } else if (st.streamKind === 'LIVE_STREAM' && audio.readyState >= 1) {
                podcastStatus.textContent = tr('hmt.media.liveStream');
            }
        } else if (st?.owner === 'bgm') {
            bgmToggle.textContent = audio.paused || audio.ended ? tr('hmt.watch.play') : tr('hmt.watch.pause');
            const seekable = st.streamKind === 'SEEKABLE_VOD' && Number.isFinite(audio.duration) && audio.duration > 0;
            bgmSeek.disabled = !seekable;
            bgmTime.textContent = seekable
                ? `${formatTime(audio.currentTime)} / ${formatTime(audio.duration)}`
                : `${formatTime(audio.currentTime)} / --:--`;
            if (seekable && !isDraggingBgmSeek) {
                bgmSeek.value = String(Math.min(100, Math.max(0, (audio.currentTime / audio.duration) * 100)));
            }
        }
    }

    function tryApplyPendingResume() {
        if (disposed) return;
        if (pendingResumePos != null && pendingSeekTargetId) {
            let st = audioSession?.getState();
            if (
                st?.owner === 'podcast' &&
                st.itemId === pendingSeekTargetId &&
                st.requestId === pendingRequestId
            ) {
                if (st.streamKind !== 'SEEKABLE_VOD') {
                    audioSession?.refreshCapabilities?.();
                    st = audioSession?.getState();
                }
                if (st?.streamKind === 'SEEKABLE_VOD' && Number.isFinite(audio.duration) && audio.duration > 0) {
                    const ok = audioSession.seekTo(Math.min(pendingResumePos, audio.duration));
                    if (ok) cancelPendingResume();
                }
            }
        }
        syncUi();
    }

    function onEnded(event) {
        if (disposed) return;
        if (sleepTimer.shouldPreventAutoNext(event)) {
            syncUi();
            return;
        }
        const st = audioSession?.getState();
        if (st?.owner === 'bgm' && st.requestId === lastRequestId) {
            const next = store.pickNextBgm(activeBgmId, 1, Math.random, playingPlaylistId);
            if (next) void playBgm(next, playingPlaylistId);
        }
        syncUi();
    }

    function onError() {
        if (disposed) return;
        const st = audioSession?.getState();
        if (st?.owner === 'podcast') {
            cancelPendingResume();
            podcastStatus.textContent = tr('hmt.media.errLoadFailed');
            syncUi();
        } else if (st?.owner === 'bgm') {
            bgmStatus.textContent = LEGACY_IOS_RISKY_EXTENSIONS.includes(activeBgmExt)
                ? tr('hmt.media.errCodecUnsupported')
                : tr('hmt.media.errLoadFailed');
            syncUi();
        }
    }

    const unsubAudio = audioHost.subscribe(syncUi);
    audio.addEventListener('loadedmetadata', tryApplyPendingResume);
    audio.addEventListener('durationchange', tryApplyPendingResume);
    audio.addEventListener('canplay', tryApplyPendingResume);
    audio.addEventListener('progress', tryApplyPendingResume);
    audio.addEventListener('ratechange', syncUi);
    audio.addEventListener('ended', onEnded);
    audio.addEventListener('error', onError);

    renderEpisodes();
    renderPlaylists();
    renderBgm();
    void (async () => {
        const persisted = await bgmIdb.listTracks();
        if (disposed) return;
        for (const meta of persisted) {
            const dot = String(meta.name || '').lastIndexOf('.');
            const ext = dot > 0 ? meta.name.slice(dot).toLowerCase() : '';
            localExts.set(meta.id, ext);
            bgmMeta.set(meta.id, { size: meta.size, duration: meta.duration, ext });
            store.addBgm({
                id: meta.id,
                title: meta.title,
                url: 'idb:' + meta.id,
                kind: 'idb',
                ephemeral: true,
                playlistId: meta.playlistId,
            });
        }
        void refreshStorageLabel();
        renderBgm();
    })();

    return {
        getStore: () => store,
        syncUi,
        toggleActive() {
            const st = audioSession?.getState();
            if (st?.owner === 'podcast') podcastToggle.click();
            else if (st?.owner === 'bgm') bgmToggle.click();
        },
        handleBgmCommand(action = 'status') {
            const st = audioSession?.getState();
            if (action === 'status') {
                if (!st || st.owner === 'none') return 'idle';
                return `${st.owner}:${audio.paused || audio.ended ? 'paused' : 'playing'}`;
            }
            if (action === 'stop') {
                if (st?.owner === 'podcast' || st?.owner === 'bgm') { stopOwner(st.owner); return 'stopped'; }
                return 'idle';
            }
            if (action === 'next' || action === 'prev') {
                const pick = store.pickNextBgm(activeBgmId, action === 'next' ? 1 : -1, Math.random, playingPlaylistId);
                if (!pick) return 'idle';
                void playBgm(pick, playingPlaylistId);
                return pick.title;
            }
            if (action === 'pause') {
                if ((st?.owner === 'podcast' || st?.owner === 'bgm') && !audio.paused) {
                    audioSession.setPauseReason('USER_PAUSE');
                    audio.pause();
                    return 'paused';
                }
                return 'idle';
            }
            if (action === 'play') {
                if (st?.owner === 'podcast' || st?.owner === 'bgm') {
                    if (audio.paused) { audioSession.setPauseReason('NONE'); void audio.play().catch(() => {}); }
                    return 'playing';
                }
                const first = store.listBgm(browsingPlaylistId)[0];
                if (first) { void playBgm(first, browsingPlaylistId); return first.title; }
                return 'idle';
            }
            if (action === 'toggle') {
                if (st?.owner === 'podcast') { podcastToggle.click(); return 'toggled'; }
                if (st?.owner === 'bgm') { bgmToggle.click(); return 'toggled'; }
                const first = store.listBgm(browsingPlaylistId)[0];
                if (first) { void playBgm(first, browsingPlaylistId); return first.title; }
                return 'idle';
            }
            return 'idle';
        },
        destroy() {
            if (disposed) return;
            disposed = true;
            setBookmarkHandler?.(null);
            window.removeEventListener('pagehide', onIdbPageHide);
            unsubAudio();
            audio.removeEventListener('loadedmetadata', tryApplyPendingResume);
            audio.removeEventListener('durationchange', tryApplyPendingResume);
            audio.removeEventListener('canplay', tryApplyPendingResume);
            audio.removeEventListener('progress', tryApplyPendingResume);
            audio.removeEventListener('ratechange', syncUi);
            audio.removeEventListener('ended', onEnded);
            audio.removeEventListener('error', onError);
            releaseIdbPlaybackUrl();
            for (const [url, timer] of opmlRevokeTimers) {
                clearTimeout(timer);
                try { URL.revokeObjectURL(url); } catch {}
            }
            opmlRevokeTimers.clear();
            chapterCtrl.dispose();
            sleepTimer.dispose();
            podcastSearch.dispose();
            localExts.clear();
            bgmMeta.clear();
            localRegistry.dispose();
            bgmIdb.close();
        },
    };
}
