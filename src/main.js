import { createClient } from '@supabase/supabase-js';
import { SUPABASE_URL, SUPABASE_PUBLIC_KEY, STORAGE_BUCKET } from './config.js';
import './style.css';

const $ = (selector) => document.querySelector(selector);
const accessScreen = $('#access-screen');
const accessMessage = $('#access-message');
const albumScreen = $('#album-screen');
const cameraMessage = $('#camera-message');
const inviteMessage = $('#invite-message');
const gallery = $('#gallery');
const photoCount = $('#photo-count');
const cameraStartArea = $('#camera-start-area');
const previewArea = $('#photo-preview-area');
const previewImage = $('#photo-preview');
const fileInput = $('#photo-file-input');
const cameraFileInput = $('#camera-file-input');
const loadMorePhotosButton = $('#load-more-photos-button');

const INVITE_STORAGE_KEY = 'snaproom-invite-token';
const INVITE_TOKEN_PATTERN = /^[a-f0-9]{64}$/i;
const GALLERY_PAGE_SIZE = 50;

let supabase;
let currentUser;
let inviteToken;
let pendingPhoto;
let previewObjectUrl;
let photoChannel;
let galleryLoadSequence = 0;
let visiblePhotoLimit = GALLERY_PAGE_SIZE;
let introTextAnimated = false;
let initialGalleryRender = true;
let nextGalleryTextDelay = 2000;
const animatedPhotoTextIds = new Set();

const isConfigured =
  SUPABASE_URL.startsWith('https://') &&
  !SUPABASE_URL.includes('YOUR_') &&
  SUPABASE_PUBLIC_KEY &&
  !SUPABASE_PUBLIC_KEY.includes('YOUR_');

function showAccess(message = '') {
  albumScreen.hidden = true;
  accessScreen.hidden = false;
  accessMessage.textContent = message;
  animateSection($('.topbar'), 0);
  animateSection($('.access-card'), 120);
  animateSection($('.footer'), 900);
  animateTextGroup([
    $('.access-card .eyebrow'),
    $('.access-card h1'),
    $('.access-card > p:not(.eyebrow):not(.error-message)'),
  ], 120);
}

function animateSection(element, delay = 0) {
  if (!element) return;
  element.classList.remove('motion-pending');
  if (element.closest('[hidden]') || element.classList.contains('motion-enter')) return;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  element.style.setProperty('--motion-delay', `${delay}ms`);
  element.classList.add('motion-enter');
}

function animateTextGroup(elements, startDelay = 120, lineDelay = 150) {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return startDelay;

  let nextDelay = startDelay;
  for (const element of elements) {
    if (!element || element.closest('[hidden]') || element.dataset.animatedText !== undefined) continue;
    const text = element.textContent;
    if (!text.trim()) continue;

    const characters = Array.from(text);
    const accessibleCopy = document.createElement('span');
    accessibleCopy.className = 'typing-accessible';
    accessibleCopy.textContent = text;

    const visualCopy = document.createElement('span');
    visualCopy.className = 'typing-visual';
    visualCopy.setAttribute('aria-hidden', 'true');

    characters.forEach((character, index) => {
      const letter = document.createElement('span');
      letter.className = 'typing-character';
      letter.textContent = character;
      letter.style.animationDelay = `${nextDelay + index * 28}ms`;
      visualCopy.append(letter);
    });

    element.dataset.animatedText = text;
    element.replaceChildren(accessibleCopy, visualCopy);
    nextDelay += lineDelay;
  }
  return nextDelay;
}

function getTextGroupFinishDelay(elements, startDelay, lineDelay = 150) {
  let latestFinish = startDelay;
  let elementIndex = 0;
  for (const element of elements) {
    if (!element || element.closest('[hidden]') || element.dataset.animatedText !== undefined) continue;
    const text = element.textContent;
    if (!text.trim()) continue;

    const characterCount = Array.from(text).length;
    latestFinish = Math.max(
      latestFinish,
      startDelay + elementIndex * lineDelay + 450 + Math.max(0, characterCount - 1) * 28,
    );
    elementIndex += 1;
  }
  return latestFinish;
}

function animateIntroText() {
  if (introTextAnimated) return;
  introTextAnimated = true;
  animateSection($('.topbar'), 0);
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  animateSection($('.album-heading'), 120);

  let nextDelay = animateTextGroup([
    $('.album-heading .eyebrow'),
    $('.album-heading h1'),
    $('.album-subtitle'),
  ], 120, 180);
  const cameraDelay = nextDelay + 300;
  animateSection($('.camera-card'), cameraDelay);
  animateSection($('#camera-start-area'), cameraDelay + 300);
  nextDelay = animateTextGroup([
    $('.camera-card-heading .eyebrow'),
    $('.camera-card-heading h2'),
    $('#camera-start-area > p'),
    ...$('.camera-card').querySelectorAll('.camera-actions button'),
  ], cameraDelay, 180);
  const galleryDelay = nextDelay + 300;
  animateSection($('.gallery-heading'), galleryDelay);
  nextDelay = animateTextGroup([
    $('.gallery-heading .eyebrow'),
    $('.gallery-title-text'),
  ], galleryDelay, 180);
  nextGalleryTextDelay = nextDelay + 240;
}

function showAlbum() {
  accessScreen.hidden = true;
  albumScreen.hidden = false;
  animateIntroText();
}

function setCameraMessage(message, isError = false) {
  cameraMessage.textContent = message;
  cameraMessage.classList.toggle('is-error', isError);
}

function setBusy(button, busy, busyText = '処理中…') {
  if (busy) {
    button.dataset.originalText = button.dataset.animatedText || button.textContent;
    button.textContent = busyText;
    button.disabled = true;
  } else {
    button.textContent = button.dataset.originalText || button.textContent;
    button.disabled = false;
  }
}

function readSavedInviteToken() {
  try {
    const token = sessionStorage.getItem(INVITE_STORAGE_KEY);
    return token && INVITE_TOKEN_PATTERN.test(token) ? token : null;
  } catch {
    return null;
  }
}

function saveInviteToken(token) {
  try {
    sessionStorage.setItem(INVITE_STORAGE_KEY, token);
  } catch {
    // The current page can still copy the invite link if session storage is unavailable.
  }
}

function clearSavedInviteToken() {
  try {
    sessionStorage.removeItem(INVITE_STORAGE_KEY);
  } catch {
    // Ignore storage restrictions; access control is enforced by Supabase.
  }
}

function makeInviteUrl(token) {
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = `invite=${encodeURIComponent(token)}`;
  return url.toString();
}

function removeInviteTokenFromAddressBar() {
  const url = new URL(window.location.href);
  const fragmentParams = new URLSearchParams(url.hash.slice(1));
  if (!url.searchParams.has('invite') && !fragmentParams.has('invite')) return;
  url.searchParams.delete('invite');
  fragmentParams.delete('invite');
  url.hash = fragmentParams.size ? fragmentParams.toString() : '';
  window.history.replaceState(window.history.state, '', url.toString());
}

function getInviteTokenFromUrl() {
  const url = new URL(window.location.href);
  const fragmentParams = new URLSearchParams(url.hash.slice(1));
  return fragmentParams.get('invite') || url.searchParams.get('invite');
}

function friendlyError(error) {
  const message = error?.message || String(error || '');
  if (/招待|invite/i.test(message)) return '招待リンクが無効か期限切れです。新しいリンクを開いてください。';
  if (/anonymous sign.?ins? (are )?disabled|anonymous provider/i.test(message)) {
    return 'Supabaseで匿名ログインを有効にしてください。設定方法はREADMEを確認してください。';
  }
  if (/Failed to fetch|NetworkError|fetch failed/i.test(message)) {
    return '通信に失敗しました。ネットワークとSupabaseの設定を確認してください。';
  }
  if (/Invalid API key|JWT/i.test(message)) return 'Supabaseの公開キーを確認してください。';
  if (/row-level security|permission denied|not allowed/i.test(message)) {
    return 'アクセスが許可されませんでした。SupabaseのSQL設定を確認してください。';
  }
  return '接続できませんでした。時間をおいてからもう一度お試しください。';
}

async function findMembership(userId) {
  const { data, error } = await supabase
    .from('album_members')
    .select('user_id')
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw error;
  return Boolean(data);
}

async function joinWithInvite(token) {
  const { error } = await supabase.rpc('join_album', { p_invite_token: token });
  if (error) throw error;
}

async function updateInviteCard() {
  const copyButton = $('#copy-invite-button');
  if (!inviteToken) {
    copyButton.disabled = true;
    inviteMessage.textContent = '招待URLを開き直すと、ここでリンクをコピーできます。';
    return;
  }

  copyButton.disabled = false;
  inviteMessage.textContent = '';
}

async function loadGallery() {
  const requestSequence = ++galleryLoadSequence;
  const { data, count, error } = await supabase
    .from('shared_photos')
    .select('id, storage_path, uploaded_by, caption, created_at', { count: 'exact' })
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .range(0, visiblePhotoLimit - 1);
  if (error) throw error;

  const photos = data || [];
  const totalCount = count ?? photos.length;
  if (requestSequence !== galleryLoadSequence) return;

  if (photos.length) {
    const { data: signedFiles, error: signedUrlError } = await supabase.storage
      .from(STORAGE_BUCKET)
      .createSignedUrls(photos.map((photo) => photo.storage_path), 60 * 60);
    if (signedUrlError) throw signedUrlError;

    const urlsByPath = new Map(
      (signedFiles || [])
        .filter((file) => file.path && file.signedUrl && !file.error)
        .map((file) => [file.path, file.signedUrl]),
    );

    if (requestSequence !== galleryLoadSequence) return;
    renderGallery(photos.map((photo) => ({ ...photo, url: urlsByPath.get(photo.storage_path) })), totalCount);
    return;
  }

  renderGallery([], totalCount);
}

function renderGallery(photos, totalCount) {
  photoCount.textContent = String(totalCount);
  loadMorePhotosButton.hidden = photos.length >= totalCount;
  const textStartDelay = initialGalleryRender ? nextGalleryTextDelay : 120;
  initialGalleryRender = false;
  if (!photos.length) {
    gallery.innerHTML = `
      <div class="empty-gallery">
        <span class="empty-icon" aria-hidden="true">▧</span>
        <strong>まだ写真がありません</strong>
        <p>最初の1枚を投稿してみましょう。</p>
      </div>`;
    gallery.classList.remove('motion-pending');
    const emptyGalleryText = [
      $('.empty-gallery strong'),
      $('.empty-gallery p'),
    ];
    animateSection($('.empty-gallery'), textStartDelay);
    const emptyGalleryFinish = getTextGroupFinishDelay(emptyGalleryText, textStartDelay, 140);
    animateTextGroup(emptyGalleryText, textStartDelay, 140);
    const inviteDelay = emptyGalleryFinish + 180;
    animateSection($('.invite-actions'), inviteDelay);
    animateTextGroup([$('#copy-invite-button')], inviteDelay);
    animateSection($('.footer'), inviteDelay + 800);
    return;
  }

  gallery.replaceChildren();
  gallery.classList.remove('motion-pending');
  const columns = window.matchMedia('(max-width: 600px)').matches ? 2 : 3;
  let renderedPhotoCount = 0;
  let latestPhotoTextFinish = textStartDelay;
  for (const photo of photos) {
    if (!photo.url) continue;

    const card = document.createElement('article');
    card.className = 'photo-card';
    const imageButton = document.createElement('button');
    imageButton.className = 'photo-image-button';
    imageButton.type = 'button';
    imageButton.setAttribute('aria-label', '写真を拡大表示');
    const image = document.createElement('img');
    image.src = photo.url;
    image.alt = photo.caption || '共有された写真';
    image.loading = 'lazy';
    image.decoding = 'async';
    imageButton.addEventListener('click', () => openImageViewer(photo.url, photo.caption || '', imageButton));
    imageButton.append(image);

    const details = document.createElement('div');
    details.className = 'photo-details';
    const caption = document.createElement('p');
    caption.className = 'photo-caption';
    caption.textContent = photo.caption || ' ';
    const date = document.createElement('time');
    date.className = 'photo-date';
    date.dateTime = photo.created_at;
    date.textContent = new Intl.DateTimeFormat('ja-JP', {
      month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
    }).format(new Date(photo.created_at));

    const meta = document.createElement('div');
    meta.className = 'photo-meta';
    meta.append(date);
    let deleteButton;
    if (photo.uploaded_by === currentUser.id) {
      deleteButton = document.createElement('button');
      deleteButton.className = 'photo-delete-button';
      deleteButton.type = 'button';
      deleteButton.textContent = '削除';
      deleteButton.setAttribute('aria-label', 'この写真を削除');
      deleteButton.addEventListener('click', () => deletePhoto(photo, deleteButton));
      meta.append(deleteButton);
    }

    details.append(caption, meta);
    card.append(imageButton, details);
    gallery.append(card);
    const cardText = [caption, date, deleteButton].filter(Boolean);
    if (!animatedPhotoTextIds.has(photo.id)) {
      animatedPhotoTextIds.add(photo.id);
      const cardTextStart = textStartDelay + Math.floor(renderedPhotoCount / columns) * 240;
      animateSection(card, cardTextStart);
      latestPhotoTextFinish = Math.max(
        latestPhotoTextFinish,
        getTextGroupFinishDelay(cardText, cardTextStart, 100),
      );
      animateTextGroup(
        cardText,
        cardTextStart,
        100,
      );
    }
    renderedPhotoCount += 1;
  }
  const loadMoreDelay = latestPhotoTextFinish + 100;
  animateSection(loadMorePhotosButton, loadMoreDelay);
  const inviteDelay = latestPhotoTextFinish + 180;
  animateSection($('.invite-actions'), inviteDelay);
  animateTextGroup([$('#copy-invite-button')], inviteDelay);
  animateSection($('.footer'), inviteDelay + 800);
}

async function loadMorePhotos(button) {
  const previousLimit = visiblePhotoLimit;
  visiblePhotoLimit += GALLERY_PAGE_SIZE;
  setBusy(button, true, '読み込み中…');
  try {
    await loadGallery();
  } catch (error) {
    visiblePhotoLimit = previousLimit;
    setCameraMessage(friendlyError(error), true);
  } finally {
    setBusy(button, false);
  }
}

async function deletePhoto(photo, button) {
  if (!window.confirm('この写真を削除しますか？削除すると元に戻せません。')) return;

  setBusy(button, true, '削除中…');
  setCameraMessage('写真を削除しています…');
  try {
    const { data, error } = await supabase
      .from('shared_photos')
      .delete()
      .eq('id', photo.id)
      .eq('uploaded_by', currentUser.id)
      .select('id')
      .maybeSingle();
    if (error) throw error;
    if (!data) throw new Error('Photo was not found or is not owned by this user.');

    const { error: storageError } = await supabase
      .storage
      .from(STORAGE_BUCKET)
      .remove([photo.storage_path]);
    await loadGallery();

    if (storageError) {
      setCameraMessage('写真は一覧から削除しましたが、保存画像の削除に失敗しました。管理者に連絡してください。', true);
      return;
    }

    setCameraMessage('写真を削除しました。');
  } catch (error) {
    setCameraMessage(friendlyError(error), true);
  } finally {
    setBusy(button, false);
  }
}

function openImageViewer(src, caption, returnFocusTo) {
  const viewer = document.createElement('div');
  viewer.className = 'image-viewer';
  viewer.setAttribute('role', 'dialog');
  viewer.setAttribute('aria-modal', 'true');
  viewer.setAttribute('aria-label', '写真を拡大表示');
  const image = document.createElement('img');
  image.src = src;
  image.alt = caption || '共有された写真';
  const close = document.createElement('button');
  close.className = 'viewer-close';
  close.type = 'button';
  close.textContent = '閉じる ✕';

  const closeViewer = () => {
    viewer.remove();
    document.removeEventListener('keydown', onKeyDown);
    returnFocusTo?.focus();
  };
  const onKeyDown = (event) => {
    if (event.key === 'Escape') closeViewer();
  };

  close.addEventListener('click', closeViewer);
  viewer.addEventListener('click', (event) => {
    if (event.target === viewer) closeViewer();
  });
  document.addEventListener('keydown', onKeyDown);
  viewer.append(close, image);
  document.body.append(viewer);
  close.focus();
}

function subscribeToPhotos() {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ready) => {
      if (settled) return;
      settled = true;
      resolve(ready);
    };

    photoChannel = supabase
      .channel('shared-album-photos')
      .on('postgres_changes', {
        event: '*', schema: 'public', table: 'shared_photos',
      }, () => {
        loadGallery().catch((error) => setCameraMessage(friendlyError(error), true));
      })
      .subscribe((status) => {
        const statusLabel = $('#realtime-status');
        const connected = status === 'SUBSCRIBED';
        statusLabel.innerHTML = `<span class="live-dot"></span>${connected ? 'リアルタイム更新中' : '再接続中'}`;
        statusLabel.classList.toggle('is-error', !connected);
        if (connected) finish(true);
        if (['CHANNEL_ERROR', 'TIMED_OUT', 'CLOSED'].includes(status)) finish(false);
      });
  });
}

async function compressImage(blob) {
  const bitmap = await createImageBitmap(blob);
  const maxSide = 1800;
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext('2d');
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  return new Promise((resolve, reject) => {
    canvas.toBlob((result) => result ? resolve(result) : reject(new Error('画像を変換できませんでした。')), 'image/jpeg', 0.84);
  });
}

function clearPreview() {
  if (previewObjectUrl) {
    URL.revokeObjectURL(previewObjectUrl);
    previewObjectUrl = null;
  }
  previewImage.removeAttribute('src');
}

async function preparePhoto(blob) {
  if (!blob || !blob.type.startsWith('image/')) {
    setCameraMessage('画像ファイルを選択してください。', true);
    return;
  }
  try {
    if (blob.size > 25 * 1024 * 1024) throw new Error('元画像が25MBを超えています。別の写真を選択してください。');
    pendingPhoto = await compressImage(blob);
    clearPreview();
    previewObjectUrl = URL.createObjectURL(pendingPhoto);
    previewImage.src = previewObjectUrl;
    cameraStartArea.hidden = true;
    previewArea.hidden = false;
    animateSection(previewArea, 0);
    animateTextGroup([
      $('#photo-preview-area label'),
      ...$('#photo-preview-area').querySelectorAll('.camera-actions button'),
    ], 120);
    setCameraMessage('写真を確認して、投稿ボタンを押してください。');
  } catch (error) {
    setCameraMessage(friendlyError(error), true);
  }
}

async function uploadPhoto(button) {
  if (!pendingPhoto || !currentUser) return;
  setBusy(button, true, '投稿中…');
  setCameraMessage('写真をアップロードしています…');
  const storagePath = `${currentUser.id}/${crypto.randomUUID()}.jpg`;
  const caption = $('#photo-caption').value.trim().slice(0, 120);
  try {
    const { error: uploadError } = await supabase.storage
      .from(STORAGE_BUCKET)
      .upload(storagePath, pendingPhoto, {
        contentType: 'image/jpeg',
        cacheControl: '3600',
        upsert: false,
      });
    if (uploadError) throw uploadError;

    const { error: insertError } = await supabase.from('shared_photos').insert({
      storage_path: storagePath,
      uploaded_by: currentUser.id,
      caption,
    });
    if (insertError) {
      const { error: cleanupError } = await supabase.storage.from(STORAGE_BUCKET).remove([storagePath]);
      if (cleanupError) throw new Error('投稿の記録に失敗し、画像の後片付けもできませんでした。管理者に連絡してください。');
      throw insertError;
    }

    pendingPhoto = null;
    clearPreview();
    $('#photo-caption').value = '';
    previewArea.hidden = true;
    cameraStartArea.hidden = false;
    setCameraMessage('投稿しました！みんなのギャラリーに反映されます。');
    await loadGallery();
  } catch (error) {
    setCameraMessage(friendlyError(error), true);
  } finally {
    setBusy(button, false);
  }
}

async function copyInviteLink() {
  if (!inviteToken) return;
  const inviteUrl = makeInviteUrl(inviteToken);
  try {
    await navigator.clipboard.writeText(inviteUrl);
    inviteMessage.textContent = '招待リンクをコピーしました。';
  } catch {
    window.prompt('この招待リンクをコピーしてください：', inviteUrl);
  }
}

function attachEvents() {
  loadMorePhotosButton.addEventListener('click', (event) => loadMorePhotos(event.currentTarget));
  $('#start-camera-button').addEventListener('click', () => cameraFileInput.click());
  $('#choose-file-button').addEventListener('click', () => fileInput.click());
  const handleSelectedPhoto = (event) => {
    const file = event.target.files?.[0];
    if (file) preparePhoto(file);
    event.target.value = '';
  };
  fileInput.addEventListener('change', handleSelectedPhoto);
  cameraFileInput.addEventListener('change', handleSelectedPhoto);
  $('#retake-button').addEventListener('click', () => {
    pendingPhoto = null;
    clearPreview();
    $('#photo-caption').value = '';
    previewArea.hidden = true;
    cameraStartArea.hidden = false;
    setCameraMessage('もう一度撮影できます。');
  });
  $('#upload-photo-button').addEventListener('click', (event) => uploadPhoto(event.currentTarget));
  $('#copy-invite-button').addEventListener('click', copyInviteLink);
  window.addEventListener('pagehide', () => {
    if (photoChannel) supabase.removeChannel(photoChannel);
    clearPreview();
  });
}

async function initialize() {
  attachEvents();
  if (!isConfigured) {
    showAccess('SupabaseのURLと公開キーをsrc/config.jsに設定してください。');
    return;
  }

  const urlToken = getInviteTokenFromUrl();
  removeInviteTokenFromAddressBar();
  const validQueryToken = urlToken && INVITE_TOKEN_PATTERN.test(urlToken) ? urlToken : null;
  const savedToken = readSavedInviteToken();
  inviteToken = validQueryToken || savedToken;
  supabase = createClient(SUPABASE_URL, SUPABASE_PUBLIC_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
  });

  try {
    const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
    if (sessionError) throw sessionError;
    let session = sessionData.session;

    if (!session && !inviteToken) {
      showAccess(urlToken ? '招待リンクの形式が正しくありません。' : '招待URLを開いてください。');
      return;
    }

    if (!session) {
      const { data, error } = await supabase.auth.signInAnonymously();
      if (error) throw error;
      session = data.session;
    }
    if (!session?.user) throw new Error('Supabaseから参加者情報を取得できませんでした。');
    currentUser = session.user;

    let isMember = await findMembership(currentUser.id);
    if (inviteToken) {
      try {
        await joinWithInvite(inviteToken);
        isMember = true;
        saveInviteToken(inviteToken);
      } catch (inviteError) {
        if (!isMember) throw inviteError;
        if (inviteToken === savedToken) clearSavedInviteToken();
        inviteToken = null;
      }
    }

    if (!isMember) {
      showAccess('招待URLから参加してください。');
      return;
    }

    showAlbum();
    await updateInviteCard();
    await subscribeToPhotos();
    await loadGallery();
  } catch (error) {
    showAccess(friendlyError(error));
  }
}

initialize();
