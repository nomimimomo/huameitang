import { validateAudioSourceUrl, probePlaybackSupport, buildSafeExternalLinkProps } from './podcast-url.mjs';
import { createPodcastBgmStore } from './podcast-bgm-store.mjs';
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
}) {
    const tr = (key, ...args) => translate(getLocaleCtx?.(), key, ...args);
    const audio = audioHost.audio;
    let disposed = false;
    let activeEpisodeId = null;
    let activeBgmId = null;
    let lastRequestId = 0;
    let pendingResumePos = null;
    let pendingSeekTargetId = null;
    let pendingRequestId = 0;

    function cancelPendingResume() {
        pendingResumePos = null;
        pendingSeekTargetId = null;
        pendingRequestId = 0;
    }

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

    let isDraggingSeek = false;
    podcastSeek.addEventListener('pointerdown', () => { isDraggingSeek = true; });
    podcastSeek.addEventListener('pointerup', () => { isDraggingSeek = false; });
    podcastSeek.addEventListener('change', () => {
        isDraggingSeek = false;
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
    podcastBack.disabled = true;
    podcastFwd.disabled = true;

    const podcastCard = make('div');
    podcastCard.className = 'hmt-media-card';
    const podcastControls = make('div');
    podcastControls.className = 'hmt-media-row';
    podcastControls.append(podcastBack, podcastToggle, podcastFwd, podcastStop);
    podcastCard.append(podcastTitle, podcastTime, podcastSeek, podcastControls, podcastStatus);

    const epTitleInput = make('input');
    epTitleInput.type = 'text';
    epTitleInput.placeholder = tr('hmt.media.titlePlaceholder');
    epTitleInput.setAttribute('aria-label', tr('hmt.media.titlePlaceholder'));
    const epUrlInput = make('input');
    epUrlInput.type = 'url';
    epUrlInput.placeholder = tr('hmt.media.urlPlaceholder');
    epUrlInput.setAttribute('aria-label', tr('hmt.media.urlPlaceholder'));
    const epForm = make('div');
    epForm.className = 'hmt-media-card';
    const epList = make('div');
    epList.className = 'hmt-media-card';

    const addEpBtn = btn(tr('hmt.media.addEpisode'), () => {
        const check = validateAudioSourceUrl(epUrlInput.value);
        if (!check.ok) {
            podcastStatus.textContent = tr(URL_ERROR_KEYS[check.reason] ?? 'hmt.media.errInvalidUrl');
            return;
        }
        const support = probePlaybackSupport(check, audio);
        const mode = support.playable ? 'direct' : 'external';
        const ep = store.addEpisode({
            title: epTitleInput.value || check.hostname,
            url: check.href,
            isSignedExpiring: check.isSignedExpiring,
            mode,
        });
        epTitleInput.value = '';
        epUrlInput.value = '';
        if (!support.playable) {
            podcastStatus.textContent = tr(URL_ERROR_KEYS[support.reason] ?? 'hmt.media.errHlsUnsupported');
        } else if (ep.ephemeral) {
            podcastStatus.textContent = tr('hmt.media.signedNotice');
        } else {
            podcastStatus.textContent = store.isDegraded() ? tr('hmt.media.degraded') : '';
        }
        renderEpisodes();
    });

    epForm.append(epTitleInput, epUrlInput, addEpBtn);
    podcastRoot.append(podcastCard, epForm, epList, btn(tr('hmt.media.clearPodcast'), () => {
        if (audioSession?.getState().owner === 'podcast') stopOwner('podcast');
        store.clearEpisodes();
        renderEpisodes();
    }));

    // BGM UI
    const bgmStatus = make('p');
    bgmStatus.setAttribute('role', 'status');
    const bgmTitle = make('strong', tr('hmt.media.bgmIdle'));
    const bgmModeBtn = btn(tr(MODE_KEYS[store.getBgmMode()]), () => {
        const currentIdx = MODE_ORDER.indexOf(store.getBgmMode());
        const nextMode = MODE_ORDER[(currentIdx + 1) % MODE_ORDER.length];
        store.setBgmMode(nextMode);
        bgmModeBtn.textContent = tr(MODE_KEYS[nextMode]);
    });
    const bgmToggle = btn(tr('hmt.watch.play'), async () => {
        const st = audioSession?.getState();
        if (st?.owner !== 'bgm') {
            const first = store.listBgm()[0];
            if (first) await playBgm(first);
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
        const prev = store.pickNextBgm(activeBgmId, -1);
        if (prev) void playBgm(prev);
    });
    const bgmNext = btn('⏭', () => {
        const next = store.pickNextBgm(activeBgmId, 1);
        if (next) void playBgm(next);
    });
    const bgmStop = btn(tr('hmt.media.stop'), () => stopOwner('bgm'));
    const bgmCard = make('div');
    bgmCard.className = 'hmt-media-card';
    const bgmControls = make('div');
    bgmControls.className = 'hmt-media-row';
    bgmControls.append(bgmPrev, bgmToggle, bgmNext, bgmStop);
    bgmCard.append(bgmTitle, bgmControls, bgmModeBtn, bgmStatus);

    const bgmTitleInput = make('input');
    bgmTitleInput.type = 'text';
    bgmTitleInput.placeholder = tr('hmt.media.titlePlaceholder');
    bgmTitleInput.setAttribute('aria-label', tr('hmt.media.titlePlaceholder'));
    const bgmUrlInput = make('input');
    bgmUrlInput.type = 'url';
    bgmUrlInput.placeholder = tr('hmt.media.urlPlaceholder');
    bgmUrlInput.setAttribute('aria-label', tr('hmt.media.urlPlaceholder'));
    const bgmForm = make('div');
    bgmForm.className = 'hmt-media-card';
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
        });
        bgmTitleInput.value = '';
        bgmUrlInput.value = '';
        bgmStatus.textContent = item.ephemeral
            ? tr('hmt.media.signedNotice')
            : (store.isDegraded() ? tr('hmt.media.degraded') : '');
        renderBgm();
    });

    bgmForm.append(bgmTitleInput, bgmUrlInput, addBgmBtn);
    bgmRoot.append(bgmCard, bgmForm, bgmList, btn(tr('hmt.media.clearBgm'), () => {
        if (audioSession?.getState().owner === 'bgm') stopOwner('bgm');
        store.clearBgm();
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
        audioSession?.releaseOwner(owner);
        if (owner === 'podcast') {
            activeEpisodeId = null;
            cancelPendingResume();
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
            bgmTitle.textContent = tr('hmt.media.bgmIdle');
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
        // Flush outgoing episode progress before clearing target or switching ownership.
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
        lastRequestId = claim?.requestId ?? 0;
        pendingSeekTargetId = ep.id;
        pendingResumePos = resumePos;
        pendingRequestId = lastRequestId;
        podcastTitle.textContent = ep.title;
        podcastStatus.textContent = ep.ephemeral ? tr('hmt.media.signedNotice') : '';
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

    async function playBgm(item) {
        if (disposed || !item) return;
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
        if (!ensureCanSwitch()) return;
        hostAudio.unlock();
        const claim = audioSession?.claimOwner('bgm', {
            itemId: item.id,
            title: item.title,
            metadata: { title: item.title, artist: tr('hmt.media.tabBgm') },
            actions: {
                previoustrack: () => {
                    const prev = store.pickNextBgm(activeBgmId, -1);
                    if (prev) void playBgm(prev);
                },
                nexttrack: () => {
                    const next = store.pickNextBgm(activeBgmId, 1);
                    if (next) void playBgm(next);
                },
            },
            onYield: nextOwner => {
                if (nextOwner !== 'bgm') {
                    activeBgmId = null;
                    bgmToggle.textContent = tr('hmt.watch.play');
                }
            },
        });
        activeBgmId = item.id;
        activeEpisodeId = null;
        cancelPendingResume();
        lastRequestId = claim?.requestId ?? 0;
        bgmTitle.textContent = item.title;
        bgmStatus.textContent = item.ephemeral ? tr('hmt.media.signedNotice') : '';
        onTrack?.({ title: item.title });
        audio.src = check.href;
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
        const props = buildSafeExternalLinkProps(url);
        if (!props) return null;
        const link = make('a', tr('hmt.media.openExternal', props.hostname));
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

    function renderBgm() {
        bgmList.replaceChildren();
        const items = store.listBgm();
        if (!items.length) {
            bgmList.append(make('p', tr('hmt.media.emptyBgm')));
            return;
        }
        items.forEach((item, idx) => {
            const card = make('div');
            card.className = 'hmt-media-card';
            card.append(make('strong', item.title + (item.ephemeral ? ' · ' + tr('hmt.media.tempBadge') : '')));
            const row = make('div');
            row.className = 'hmt-media-row';
            row.append(
                btn(tr('hmt.watch.play'), () => void playBgm(item)),
                btn('↑', () => { if (store.moveBgm(item.id, -1)) renderBgm(); }),
                btn('↓', () => { if (store.moveBgm(item.id, 1)) renderBgm(); }),
                btn(tr('hmt.media.remove'), () => {
                    if (activeBgmId === item.id) stopOwner('bgm');
                    store.removeBgm(item.id);
                    renderBgm();
                }),
            );
            const upBtn = row.children[1];
            const downBtn = row.children[2];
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
            const seekable = st.streamKind === 'SEEKABLE_VOD' && Number.isFinite(audio.duration) && audio.duration > 0;
            podcastSeek.disabled = !seekable;
            podcastBack.disabled = !seekable;
            podcastFwd.disabled = !seekable;
            podcastTime.textContent = seekable
                ? `${formatTime(audio.currentTime)} / ${formatTime(audio.duration)}`
                : `${formatTime(audio.currentTime)} / --:--`;
            if (seekable && !isDraggingSeek) {
                podcastSeek.value = String(Math.min(100, Math.max(0, (audio.currentTime / audio.duration) * 100)));
            }
            if (st.streamKind === 'NON_SEEKABLE' && audio.readyState >= 1) {
                podcastStatus.textContent = tr('hmt.media.noSeekBookmark');
            } else if (st.streamKind === 'LIVE_STREAM' && audio.readyState >= 1) {
                podcastStatus.textContent = tr('hmt.media.liveStream');
            }
        } else if (st?.owner === 'bgm') {
            bgmToggle.textContent = audio.paused || audio.ended ? tr('hmt.watch.play') : tr('hmt.watch.pause');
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

    function onEnded() {
        if (disposed) return;
        const st = audioSession?.getState();
        if (st?.owner === 'bgm' && st.requestId === lastRequestId) {
            const next = store.pickNextBgm(activeBgmId, 1);
            if (next) void playBgm(next);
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
            bgmStatus.textContent = tr('hmt.media.errLoadFailed');
            syncUi();
        }
    }

    const unsubAudio = audioHost.subscribe(syncUi);
    audio.addEventListener('loadedmetadata', tryApplyPendingResume);
    audio.addEventListener('durationchange', tryApplyPendingResume);
    audio.addEventListener('canplay', tryApplyPendingResume);
    audio.addEventListener('progress', tryApplyPendingResume);
    audio.addEventListener('ended', onEnded);
    audio.addEventListener('error', onError);

    renderEpisodes();
    renderBgm();

    return {
        getStore: () => store,
        syncUi,
        toggleActive() {
            const st = audioSession?.getState();
            if (st?.owner === 'podcast') podcastToggle.click();
            else if (st?.owner === 'bgm') bgmToggle.click();
        },
        destroy() {
            if (disposed) return;
            disposed = true;
            setBookmarkHandler?.(null);
            unsubAudio();
            audio.removeEventListener('loadedmetadata', tryApplyPendingResume);
            audio.removeEventListener('durationchange', tryApplyPendingResume);
            audio.removeEventListener('canplay', tryApplyPendingResume);
            audio.removeEventListener('progress', tryApplyPendingResume);
            audio.removeEventListener('ended', onEnded);
            audio.removeEventListener('error', onError);
        },
    };
}
