(function () {
  'use strict';
  const SUPABASE_URL = 'https://niwapjafzaizlnenuyui.supabase.co';
  const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_dDLvjwmNBaFMqOWASxwQpw_Uf408kX4';
  let supabaseClient = null;
  const $ = (id) => document.getElementById(id);
  let activeUserId = null;
  let authContext = null;
  let isSubmitting = false;
  let activationGeneration = 0;
  let activeProfile = null;
  let workspaceSwitchBusy = false;
  // Keep activation errors visible even if a delayed SIGNED_OUT event arrives.
  let persistentLoginMessage = '';
  // A request that got no answer (weak signal, offline) is not a missing permission: the session stays, so a
  // reload signs back in without the password. Database reads report it as "TypeError: <browser text>".
  const CONNECTION_MESSAGE = 'Koneksi ke server terputus. Periksa internet lalu muat ulang halaman.';
  const isConnectionError = (error) => ['AuthRetryableFetchError', 'FunctionsFetchError'].includes(error?.name) ||
    /^TypeError: /.test(String(error?.message || ''));

  const developerOutletKey = (userId) => 'guestops_dev_outlet:' + userId;
  function savedDeveloperOutlet(userId, workspaces) {
    try {
      const savedId = window.sessionStorage.getItem(developerOutletKey(userId));
      return workspaces.some((workspace) => workspace.id === savedId) ? savedId : null;
    } catch { return null; }
  }
  function rememberDeveloperOutlet(context) {
    if (!context?.isGlobalDeveloper) return;
    try { window.sessionStorage.setItem(developerOutletKey(context.userId), context.workspaceId); }
    catch { /* The current outlet still works when browser storage is unavailable. */ }
  }
  function forgetDeveloperOutlet(userId) {
    if (!userId) return;
    try { window.sessionStorage.removeItem(developerOutletKey(userId)); }
    catch { /* Signing out must still work when browser storage is unavailable. */ }
  }

  // Login needs at least one open division per outlet, so the last open one cannot be closed.
  function divisionCloseBlocked(divisions, divisionId) {
    return !divisions.some((item) => item.is_active && item.id !== divisionId);
  }

  function setMessage(message, type) {
    const element = $('authMessage');
    if (!element) return;
    element.textContent = message || '';
    element.classList.toggle('is-success', type === 'success');
  }

  function setLoading(loading) {
    const button = $('authSubmitButton');
    if (!button) return;
    button.disabled = loading;
    button.querySelector('span').textContent = loading ? 'Memeriksa akun...' : 'Masuk workspace';
  }

  function showLogin(message) {
    if (message) persistentLoginMessage = message;
    const visibleMessage = persistentLoginMessage || message || '';
    const emailInput = $('authEmail');
    if (emailInput) emailInput.value = '';
    activationGeneration += 1;
    activeUserId = null;
    activeProfile = null;
    authContext = null;
    window.dispatchEvent(new CustomEvent('app:auth-signed-out'));
    document.body.classList.remove('auth-ready', 'workspace-switching');
    document.body.classList.add('auth-locked');
    setLoading(false);
    setMessage(visibleMessage);
  }

  // knownMemberships: the rows sign-in already read, so they are not fetched again.
  async function buildWorkspaceContext(userId, email, profile, workspaces, selectedWorkspaceId, divisionSelection, isCurrent, knownMemberships) {
    const workspace = workspaces.find((item) => item.id === selectedWorkspaceId);
    if (!workspace) throw new Error('Outlet yang dipilih tidak ditemukan.');
    const isDeveloper = profile.role === 'developer';
    // Independent reads run together; each extra round trip adds to every sign-in and outlet switch.
    const [membershipResult, divisionsResult, linksResult] = await Promise.all([
      isDeveloper ? { data: null, error: null }
        : knownMemberships ? { data: knownMemberships.find((item) => item.workspace_id === selectedWorkspaceId) || null, error: null }
        : supabaseClient.from('workspace_memberships').select('workspace_id, role')
          .eq('user_id', userId).eq('workspace_id', selectedWorkspaceId).maybeSingle(),
      supabaseClient.from('divisions').select('id, name, is_active')
        .eq('workspace_id', selectedWorkspaceId).eq('is_active', true).order('name'),
      isDeveloper ? { data: null, error: null }
        : supabaseClient.from('workspace_division_memberships').select('division_id')
          .eq('workspace_id', selectedWorkspaceId).eq('user_id', userId)
    ]);
    if (isCurrent && !isCurrent()) return null;
    const lost = [membershipResult, divisionsResult, linksResult].find((result) => isConnectionError(result.error));
    if (lost) throw lost.error;
    const membership = membershipResult.data;
    if (!isDeveloper && (membershipResult.error || !membership)) throw new Error('Akses ke outlet ini tidak tersedia.');
    const divisions = divisionsResult.data;
    if (divisionsResult.error || !divisions?.length) throw new Error('Daftar divisi outlet belum dapat dimuat.');
    let assignedDivisions = divisions;
    if (!isDeveloper && membership.role !== 'admin') {
      const { data: links, error } = linksResult;
      if (error || !links?.length) throw new Error('Akun belum ditugaskan ke divisi.');
      const allowed = new Set(links.map((item) => item.division_id));
      assignedDivisions = divisions.filter((item) => allowed.has(item.id));
    }
    if (!assignedDivisions.length) throw new Error('Akun belum memiliki divisi aktif.');
    const selected = assignedDivisions.find((item) => item.id === divisionSelection) ||
      assignedDivisions.find((item) => item.name.trim().toLowerCase() === 'service') || assignedDivisions[0];
    return { userId, email, role:profile.role, workspaceId:selectedWorkspaceId, workspaceName:workspace.name,
      workspaceRole:profile.role === 'developer' ? 'developer' : membership.role, workspaces, divisions:assignedDivisions,
      activeDivisionId:selected.id, activeDivisionName:selected.name,
      divisionMode:'single', isGlobalDeveloper:profile.role === 'developer' };
  }
  function closeScopeDropdowns() {
    ['Outlet','Division'].forEach((name) => {
      const menu=$('workspace'+name+'Menu');
      const trigger=$('workspace'+name+'Trigger');
      if(menu)menu.hidden=true;
      if(trigger)trigger.setAttribute('aria-expanded','false');
    });
  }
  function placeScopeMenu(menu, trigger) {
    menu.classList.remove('opens-up');
    menu.style.removeProperty('max-height');
    const gap=8, margin=12;
    const field=trigger.parentElement||trigger;
    const fieldRect=field.getBoundingClientRect();
    const spaceBelow=window.innerHeight-fieldRect.bottom-gap-margin;
    const spaceAbove=fieldRect.top-gap-margin;
    if(menu.scrollHeight<=spaceBelow)return;
    if(spaceAbove>spaceBelow){
      menu.classList.add('opens-up');
      menu.style.maxHeight=Math.max(120,spaceAbove)+'px';
    }else{
      menu.style.maxHeight=Math.max(96,spaceBelow)+'px';
    }
  }
  // shortcut: logos ship in assets/images/outlets and match by outlet name, so a new or renamed outlet needs its file listed here; move to a workspaces column if outlets should upload their own.
  function outletLogoSrc(outletName) {
    const key=String(outletName||'').toLowerCase().replace(/[^a-z]/g,'');
    const file=['lazy-jennie','mannaka','rumah-sejoli'].find((name)=>key.includes(name.replace(/-/g,'')));
    return file?'assets/images/outlets/'+file+'.png':'';
  }
  // The outlet picker shows the logo in place of the name; alt keeps the name for screen readers, and a failed load shows the name.
  function outletLabel(name) {
    const text=document.createElement('span');
    text.textContent=name;
    const src=outletLogoSrc(name);
    if(!src)return text;
    const logo=document.createElement('img');
    logo.className='scope-outlet-logo';
    logo.alt=name;
    logo.onerror=()=>logo.replaceWith(text);
    logo.src=src;
    return logo;
  }
  function renderScopeMenu(type, items, selectedId) {
    const menu=$(type==='outlet'?'workspaceOutletMenu':'workspaceDivisionMenu');
    if(!menu)return;
    menu.replaceChildren();
    items.forEach((item) => {
      const option=document.createElement('button');
      option.type='button';
      option.className='scope-dropdown-option'+(item.id===selectedId?' is-selected':'');
      option.setAttribute('role','option');
      option.setAttribute('aria-selected',String(item.id===selectedId));
      option.dataset.scopeOption=item.id;
      const label=document.createElement('span');
      label.textContent=item.name;
      const check=document.createElement('span');
      check.className='scope-dropdown-check';
      check.setAttribute('aria-hidden','true');
      check.textContent=item.id===selectedId?'✓':'';
      option.append(type==='outlet'?outletLabel(item.name):label,check);
      menu.appendChild(option);
    });
  }
  function renderScopeSelectors() {
    const wrap=$('workspaceScopeSwitcher');
    const outletTrigger=$('workspaceOutletTrigger');
    const divisionTrigger=$('workspaceDivisionTrigger');
    if(!wrap || !outletTrigger || !divisionTrigger || !authContext?.isGlobalDeveloper){
      if(wrap)wrap.hidden=true;
      closeScopeDropdowns();
      return;
    }
    wrap.hidden=false;
    $('workspaceOutletValue').replaceChildren(outletLabel(authContext.workspaceName||'Pilih outlet'));
    $('workspaceDivisionValue').textContent=authContext.activeDivisionName||'Pilih divisi';
    renderScopeMenu('outlet',authContext.workspaces,authContext.workspaceId);
    renderScopeMenu('division',authContext.divisions,authContext.activeDivisionId);
    outletTrigger.disabled=workspaceSwitchBusy;
    divisionTrigger.disabled=workspaceSwitchBusy;
  }
  function toggleScopeDropdown(type) {
    if(workspaceSwitchBusy || !authContext?.isGlobalDeveloper)return;
    const menu=$(type==='outlet'?'workspaceOutletMenu':'workspaceDivisionMenu');
    const trigger=$(type==='outlet'?'workspaceOutletTrigger':'workspaceDivisionTrigger');
    if(!menu || !trigger)return;
    const shouldOpen=menu.hidden;
    closeScopeDropdowns();
    if(shouldOpen){
      menu.hidden=false;
      trigger.setAttribute('aria-expanded','true');
      placeScopeMenu(menu,trigger);
    }
  }
  async function switchWorkspaceContext(workspaceId, divisionSelection) {
    if(workspaceSwitchBusy || !authContext?.isGlobalDeveloper)return;
    workspaceSwitchBusy=true;renderScopeSelectors();
    const generation=++activationGeneration,userId=activeUserId,current=authContext;
    try{
      const {data,error}=await supabaseClient.auth.getSession();
      if(error || data?.session?.user?.id!==userId || generation!==activationGeneration)throw new Error('Sesi akun berubah. Silakan masuk kembali.');
      const next=await buildWorkspaceContext(userId,current.email,activeProfile,current.workspaces,workspaceId,divisionSelection,()=>generation===activationGeneration);
      if(!next || generation!==activationGeneration)return;
      authContext=next;document.body.classList.add('workspace-switching');
      renderScopeSelectors();window.dispatchEvent(new CustomEvent('app:workspace-context-changed',{detail:next}));
    }catch(error){
      console.error('Workspace switch failed:',error);setMessage(error.message||'Outlet atau divisi gagal diganti.');
      renderScopeSelectors();
    }finally{workspaceSwitchBusy=false;renderScopeSelectors();}
  }
  let divisionAdminRows=[];
  async function loadDivisionAdmin() {
    const wrap=$('divisionAdmin'), list=$('divisionAdminList');
    if(!wrap || !list)return;
    wrap.hidden=!authContext?.isGlobalDeveloper;
    if(wrap.hidden)return;
    const workspaceId=authContext.workspaceId;
    list.textContent='Memuat divisi...';
    const {data,error}=await supabaseClient.from('divisions').select('id,name,is_active').eq('workspace_id',workspaceId).order('name');
    if(authContext?.workspaceId!==workspaceId)return;
    if(error){list.textContent='Daftar divisi gagal dimuat.';return;}
    divisionAdminRows=data||[];
    list.replaceChildren(...divisionAdminRows.map((item)=>{
      const row=document.createElement('div');
      row.className='division-admin-row';
      const name=document.createElement('span');
      name.textContent=item.name;
      const status=document.createElement('small');
      status.className=item.is_active?'is-open':'is-closed';
      status.textContent=item.is_active?'Buka':'Tutup';
      const button=document.createElement('button');
      button.type='button';
      button.dataset.divisionToggle=item.id;
      button.textContent=item.is_active?'Tutup':'Buka';
      button.setAttribute('aria-label',(item.is_active?'Tutup divisi ':'Buka divisi ')+item.name);
      row.append(name,status,button);
      return row;
    }));
  }
  async function toggleDivision(divisionId) {
    const item=divisionAdminRows.find((row)=>row.id===divisionId);
    if(!item || workspaceSwitchBusy || !authContext?.isGlobalDeveloper)return;
    const closing=item.is_active;
    if(closing && divisionCloseBlocked(divisionAdminRows,divisionId)){window.alert('Minimal satu divisi harus tetap buka.');return;}
    if(closing && !window.confirm('Tutup divisi '+item.name+'? Divisi ini hilang dari pilihan semua akun, termasuk Developer. Datanya tetap tersimpan dan bisa dibuka lagi di sini.'))return;
    const {error}=await supabaseClient.from('divisions').update({is_active:!closing}).eq('id',divisionId);
    if(error){window.alert('Divisi gagal '+(closing?'ditutup':'dibuka')+'. Coba lagi.');return;}
    const stay=closing && divisionId===authContext.activeDivisionId?null:authContext.activeDivisionId;
    await switchWorkspaceContext(authContext.workspaceId,stay);
  }

  // Verify the signed-in user's own database profile before revealing the app.
  async function activateSession(session) {
    if (!session || !session.user) {
      showLogin('');
      return;
    }
    const userId = session.user.id;
    if (activeUserId === userId && authContext) return;
    if (activeUserId && activeUserId !== userId) showLogin('');
    const generation = ++activationGeneration;
    const isCurrent = () => generation === activationGeneration;
    const verifyLiveUser = async () => {
      const { data, error: authError } = await supabaseClient.auth.getUser();
      if (isConnectionError(authError) && isCurrent()) showLogin(CONNECTION_MESSAGE);
      return !authError && data?.user?.id === userId && isCurrent();
    };
    if (!(await verifyLiveUser())) return;
    if (activeUserId === userId && document.body.classList.contains('auth-ready')) return;
    document.body.classList.remove('auth-ready');
    document.body.classList.add('auth-locked');
    setLoading(true);
    setMessage('Memverifikasi izin akun...', 'success');

    const [profileResult, membershipResult] = await Promise.all([
      supabaseClient.from('profiles').select('id, display_name, role').eq('id', userId).single(),
      supabaseClient.from('workspace_memberships').select('workspace_id, role').eq('user_id', userId)
    ]);
    const { data: profile, error } = profileResult;

    if (!isCurrent()) return;
    if (error || !profile || !['developer', 'admin', 'service'].includes(profile.role)) {
      await failActivation('Akun belum memiliki izin akses. Hubungi Developer untuk pengaturan role.', error);
      return;
    }

    const { data: memberships, error: membershipError } = membershipResult;
    if (membershipError || (profile.role !== 'developer' && !memberships?.length)) {
      await failActivation('Akun belum terhubung ke workspace. Hubungi Developer.', membershipError); return;
    }
    let workspaces=[];
    if(profile.role==='developer'){
      const {data,error:workspaceError}=await supabaseClient.from('workspaces').select('id,name').order('name');
      if(!isCurrent())return;
      if(workspaceError||!data?.length){await failActivation('Daftar outlet belum dapat dimuat. Hubungi Developer.',workspaceError);return;}
      workspaces=data;
    }else{
      const selectedMembership=memberships[0];
      const {data,error:workspaceError}=await supabaseClient.from('workspaces').select('id,name').eq('id',selectedMembership.workspace_id).single();
      if(!isCurrent())return;
      if(workspaceError||!data){await failActivation('Outlet akun belum dapat dimuat. Hubungi Developer.',workspaceError);return;}
      workspaces=[data];
    }
    const defaultWorkspaceId=memberships?.[0]?.workspace_id||workspaces[0].id;
    const selectedWorkspaceId=profile.role==='developer'
      ? savedDeveloperOutlet(userId,workspaces)||defaultWorkspaceId : defaultWorkspaceId;
    let nextContext;
    try{nextContext=await buildWorkspaceContext(userId,session.user.email||'',profile,workspaces,selectedWorkspaceId,null,isCurrent,memberships);}
    catch(contextError){await failActivation(contextError.message||'Workspace akun belum dapat dimuat.',contextError);return;}
    if(!nextContext||!isCurrent())return;
    activeProfile=profile;activeUserId=userId;authContext=nextContext;renderScopeSelectors();
    const displayName = profile.display_name || session.user.email || 'User';
    const initials = displayName.trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase();
    const profileButton = $('authProfileButton');
    if (profileButton) {
      profileButton.textContent = initials || 'US';
      profileButton.title = displayName + ' · ' + profile.role + ' · Klik untuk keluar';
      profileButton.setAttribute('aria-label', 'Keluar dari akun ' + displayName);
    }
    const logoutButton = $('authLogoutButton');
    if (logoutButton) logoutButton.title = 'Keluar dari akun ' + displayName;
    document.body.classList.remove('auth-ready');
    document.body.classList.add('auth-locked');
    setMessage('Memuat data workspace...', 'success');
    window.dispatchEvent(new CustomEvent('app:auth-ready', { detail: authContext }));
  }

  async function markReady(expectedUserId, expectedWorkspaceId) {
    const generation = activationGeneration;
    if (!supabaseClient || !authContext || activeUserId !== expectedUserId ||
        authContext.userId !== expectedUserId || authContext.workspaceId !== expectedWorkspaceId) return false;
    // Sign-in already asked the server; this re-check only needs the local session.
    const { data, error } = await supabaseClient.auth.getSession();
    if (error || data?.session?.user?.id !== expectedUserId || generation !== activationGeneration ||
        activeUserId !== expectedUserId || authContext?.workspaceId !== expectedWorkspaceId) return false;
    document.body.classList.remove('auth-locked', 'workspace-switching');
    document.body.classList.add('auth-ready');
    rememberDeveloperOutlet(authContext);
    setLoading(false);
    persistentLoginMessage = ''; // a session kept after a dropped connection can open without a new sign-in
    setMessage('');
    return true;
  }

  async function failActivation(message, error) {
    if (isConnectionError(error)) { showLogin(CONNECTION_MESSAGE); return; }
    // Let Supabase finish signing out before showing the reason; SIGNED_OUT
    // also calls showLogin('') and would otherwise erase the error immediately.
    if (supabaseClient) {
      try { await supabaseClient.auth.signOut({ scope: 'local' }); }
      catch (error) { console.error('Failed to close invalid session:', error); }
    }
    showLogin(message || 'Workspace gagal dimuat. Silakan masuk kembali.');
  }

  // Sign in with Supabase Auth; the role is read from the protected profiles table.
  async function handleLogin(event) {
    event.preventDefault();
    if (isSubmitting) return;
    if (!supabaseClient) {
      setMessage('Layanan autentikasi belum termuat. Periksa koneksi internet lalu muat ulang halaman.');
      return;
    }
    const email = $('authEmail').value.trim();
    const password = $('authPassword').value;
    if (!email || !password) {
      setMessage('Email dan password wajib diisi.');
      return;
    }
    isSubmitting = true;
    persistentLoginMessage = '';
    setLoading(true);
    setMessage('');
    const { data: loginData, error: loginError } = await supabaseClient.functions.invoke('auth-login', {
      body: { email, password }
    });
    if (loginError || !loginData?.access_token || !loginData?.refresh_token) {
      setMessage(loginError?.context?.status === 429
        ? 'Terlalu banyak percobaan masuk. Tunggu beberapa menit lalu coba lagi.'
        : isConnectionError(loginError) ? CONNECTION_MESSAGE
        : 'Email atau password tidak sesuai, atau akun belum dapat digunakan.');
      setLoading(false);
      isSubmitting = false;
      return;
    }
    const { data: sessionData, error: sessionError } = await supabaseClient.auth.setSession({
      access_token: loginData.access_token,
      refresh_token: loginData.refresh_token
    });
    if (sessionError || !sessionData?.session) {
      setMessage('Sesi gagal dibuat. Silakan coba masuk kembali.');
      setLoading(false);
      isSubmitting = false;
      return;
    }
    await activateSession(sessionData.session);
    isSubmitting = false;
  }

  let logoutInProgress = false;

  function setLogoutLoading(loading) {
    const profileButton = $('authProfileButton');
    const logoutButton = $('authLogoutButton');
    [profileButton, logoutButton].forEach((button) => {
      if (!button) return;
      button.disabled = loading;
      button.classList.toggle('is-logging-out', loading);
      button.setAttribute('aria-busy', String(loading));
      if (loading) {
        button.title = 'Sedang keluar...';
        button.replaceChildren(Object.assign(document.createElement('span'), {
          className: 'auth-logout-spinner',
          ariaHidden: 'true'
        }));
      }
    });
    if (!loading) {
      const displayName = activeProfile?.display_name || 'User';
      if (profileButton) {
        const initials = displayName.trim().split(/\\s+/).slice(0, 2)
          .map((part) => part[0]).join('').toUpperCase();
        profileButton.textContent = initials || 'US';
        profileButton.title = displayName + ' · Klik untuk keluar';
      }
      if (logoutButton) {
        logoutButton.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 17l5-5-5-5M15 12H3"/><path d="M12 3h6a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-6"/></svg>';
        logoutButton.title = 'Keluar dari akun ' + displayName;
      }
    }
  }

  function confirmLogout() {
    return new Promise((resolve) => {
      const previousFocus = document.activeElement;
      const overlay = document.createElement('div');
      overlay.className = 'logout-confirm-overlay';
      overlay.innerHTML = `
        <section class="logout-confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="logoutConfirmTitle" aria-describedby="logoutConfirmDescription">
          <div class="logout-confirm-mark" aria-hidden="true">
            <svg viewBox="0 0 24 24"><path d="M10 17l5-5-5-5M15 12H3M12 3h6a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-6"/></svg>
          </div>
          <h2 id="logoutConfirmTitle">Keluar dari akun?</h2>
          <p id="logoutConfirmDescription">Kamu yakin ingin mengakhiri sesi Guest Operational sekarang?</p>
          <div class="logout-confirm-actions">
            <button type="button" class="logout-confirm-cancel">Batal</button>
            <button type="button" class="logout-confirm-accept">Keluar</button>
          </div>
        </section>`;
      document.body.appendChild(overlay);

      const cancelButton = overlay.querySelector('.logout-confirm-cancel');
      const acceptButton = overlay.querySelector('.logout-confirm-accept');
      let settled = false;
      const finish = (confirmed) => {
        if (settled) return;
        settled = true;
        document.removeEventListener('keydown', onKeydown);
        overlay.classList.remove('is-visible');
        window.setTimeout(() => overlay.remove(), 160);
        if (previousFocus && typeof previousFocus.focus === 'function') previousFocus.focus();
        resolve(confirmed);
      };
      const onKeydown = (event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          finish(false);
        } else if (event.key === 'Tab') {
          event.preventDefault();
          (document.activeElement === cancelButton ? acceptButton : cancelButton).focus();
        }
      };
      cancelButton.addEventListener('click', () => finish(false));
      acceptButton.addEventListener('click', () => finish(true));
      overlay.addEventListener('click', (event) => {
        if (event.target === overlay) finish(false);
      });
      document.addEventListener('keydown', onKeydown);
      requestAnimationFrame(() => {
        overlay.classList.add('is-visible');
        cancelButton.focus();
      });
    });
  }

  async function handleLogout() {
    if (logoutInProgress || !(await confirmLogout())) return;
    logoutInProgress = true;
    setLogoutLoading(true);
    forgetDeveloperOutlet(activeUserId);
    try {
      showLogin('Anda sudah keluar dari workspace.');
      await supabaseClient.auth.signOut({ scope: 'local' });
      $('authPassword').value = '';
    } finally {
      logoutInProgress = false;
      setLogoutLoading(false);
    }
  }

  function init() {
    const emailInput = $('authEmail');
    if (emailInput) emailInput.value = '';
    $('authLoginForm').addEventListener('submit', handleLogin);
    if (!window.supabase || typeof window.supabase.createClient !== 'function') {
      setMessage('Layanan autentikasi belum termuat. Periksa koneksi internet lalu muat ulang halaman.');
      return;
    }
    supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);
    $('authPasswordToggle').addEventListener('click', function () {
      const password = $('authPassword');
      const visible = password.type === 'password';
      password.type = visible ? 'text' : 'password';
      this.setAttribute('aria-label', visible ? 'Sembunyikan password' : 'Tampilkan password');
    });
    $('authLogoutButton').addEventListener('click', handleLogout);
    $('workspaceOutletTrigger')?.addEventListener('click',()=>toggleScopeDropdown('outlet'));
    $('workspaceDivisionTrigger')?.addEventListener('click',()=>toggleScopeDropdown('division'));
    $('workspaceOutletMenu')?.addEventListener('click',(event)=>{
      const option=event.target.closest('[data-scope-option]');
      if(!option || !authContext?.isGlobalDeveloper)return;
      const value=option.dataset.scopeOption;
      closeScopeDropdowns();
      if(value!==authContext.workspaceId)switchWorkspaceContext(value,null);
    });
    $('workspaceDivisionMenu')?.addEventListener('click',(event)=>{
      const option=event.target.closest('[data-scope-option]');
      if(!option || !authContext?.isGlobalDeveloper)return;
      const value=option.dataset.scopeOption;
      closeScopeDropdowns();
      if(value!==authContext.activeDivisionId)switchWorkspaceContext(authContext.workspaceId,value);
    });
    document.addEventListener('pointerdown',(event)=>{
      if(!$('workspaceScopeSwitcher')?.contains(event.target))closeScopeDropdowns();
    });
    document.addEventListener('keydown',(event)=>{
      if(event.key==='Escape')closeScopeDropdowns();
    });
    const scopeDialog = $('workspaceScopeDialog');
    const drawerScopeButton = $('drawerScopeButton');
    if (scopeDialog && drawerScopeButton) {
      drawerScopeButton.addEventListener('click', () => {
        if (!authContext?.isGlobalDeveloper || scopeDialog.open) return;
        scopeDialog.showModal();
        loadDivisionAdmin();
      });
      $('divisionAdminList')?.addEventListener('click', (event) => {
        const button = event.target.closest('[data-division-toggle]');
        if (button) toggleDivision(button.dataset.divisionToggle);
      });
      $('scopeDialogClose')?.addEventListener('click', () => scopeDialog.close());
      scopeDialog.addEventListener('click', (event) => {
        if (event.target === scopeDialog) scopeDialog.close();
      });
      scopeDialog.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape') return;
        if (!scopeDialog.querySelector('.scope-dropdown-menu:not([hidden])')) return;
        event.preventDefault();
        closeScopeDropdowns();
      });
      scopeDialog.addEventListener('close', () => {
        closeScopeDropdowns();
        drawerScopeButton.focus();
      });
      window.addEventListener('app:workspace-context-changed', () => {
        if (scopeDialog.open) scopeDialog.close();
      });
    }
    $('authProfileButton').addEventListener('click', handleLogout);

    supabaseClient.auth.onAuthStateChange(function (event, session) {
      if (event === 'SIGNED_OUT') {
        showLogin('');
        return;
      }
      if (event === 'INITIAL_SESSION' || event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED') {
        window.setTimeout(function () { activateSession(session); }, 0);
      }
    });
    supabaseClient.auth.getSession().then(function (result) {
      activateSession(result.data && result.data.session);
    }).catch(function () {
      showLogin('Sesi tidak dapat diperiksa. Periksa koneksi lalu coba lagi.');
    });
  }

  window.AppAuth = {
    signOut: handleLogout,
    getClient: function () { return supabaseClient; },
    getContext: function () { return authContext; },
    outletLogoSrc,
    markReady,
    failActivation
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
}());
