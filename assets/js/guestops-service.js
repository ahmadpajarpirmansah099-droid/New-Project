(function (root) {
  'use strict';

  let client = null;
  let workspaceId = null;
  let ready = false;
  let writeQueue = Promise.resolve();
  let pendingWrites = 0;
  let writesStarted = 0;
  let serviceGeneration = 0;
  let persistedGuestRows = new Map();
  let persistedReservationRows = new Map();
  let guestVersions = new Map();
  let reservationVersions = new Map();
  let persistedSettingsFingerprint = null;

  const toIso = value => new Date(Number(value) || Date.now()).toISOString();
  const toMs = value => value ? new Date(value).getTime() : null;

  // The screens only read a recent window; older days are fetched when the
  // date-range picker asks for them.
  const LOAD_WINDOW_DAYS = 60;
  let loadedRanges = [];
  function dayString(date) {
    return date.getFullYear() + '-' +
      String(date.getMonth() + 1).padStart(2, '0') + '-' +
      String(date.getDate()).padStart(2, '0');
  }
  function loadWindowStart() {
    const date = new Date();
    date.setDate(date.getDate() - LOAD_WINDOW_DAYS);
    return dayString(date);
  }
  function markLoadedRange(start, end) {
    if (loadedRanges.some(range => range.start <= start && range.end >= end)) return;
    loadedRanges.push({ start, end });
  }
  function covers(start, end) {
    return loadedRanges.some(range => range.start <= start && range.end >= end);
  }

  function requireReady() {
    if (!ready || !client || !workspaceId) {
      throw new Error('Koneksi database belum siap. Muat ulang halaman dan masuk kembali.');
    }
  }

  function mapGuest(row) {
    return {
      id: row.id,
      ticket: row.ticket,
      day: row.service_date,
      name: row.guest_name,
      pack: row.pack,
      phone: row.phone || '',
      smoking: typeof row.smoking === 'boolean' ? row.smoking : null,
      status: row.status,
      created: toMs(row.created_at),
      resolved: toMs(row.resolved_at),
      seatedAt: toMs(row.seated_at),
      tableLabel: row.table_label || '',
      reservationId: row.reservation_id || null,
      reservationCode: null,
      reservationTable: null,
      audit: []
    };
  }

  function mapReservation(row) {
    return {
      id: row.id,
      code: row.code,
      date: row.reservation_date,
      time: String(row.reservation_time).slice(0, 5),
      name: row.guest_name,
      pack: row.pack,
      phone: row.phone || '',
      smoking: row.smoking || '',
      note: row.note || '',
      table: row.table_label || '',
      status: row.status,
      created: toMs(row.created_at),
      guestId: null,
      seatedAt: toMs(row.seated_at)
    };
  }

  function guestRecord(item) {
    return {
      id: item.id,
      workspace_id: workspaceId,
      reservation_id: item.reservationId || null,
      ticket: item.ticket,
      service_date: item.day,
      guest_name: item.name,
      pack: item.pack,
      phone: item.phone || null,
      smoking: typeof item.smoking === 'boolean' ? item.smoking : null,
      status: item.status,
      created_at: toIso(item.created),
      seated_at: item.seatedAt ? toIso(item.seatedAt) : null,
      table_label: item.tableLabel || null,
      resolved_at: item.resolved ? toIso(item.resolved) : null
    };
  }

  function reservationRecord(item) {
    return {
      id: item.id,
      workspace_id: workspaceId,
      code: item.code,
      reservation_date: item.date,
      reservation_time: item.time,
      guest_name: item.name,
      pack: item.pack,
      phone: item.phone || null,
      smoking: item.smoking || null,
      note: item.note || null,
      table_label: item.table || null,
      status: item.status
    };
  }

  function recordFingerprint(record) {
    return JSON.stringify(Object.keys(record).filter(key => key !== 'workspace_id').map(key => record[key]));
  }

  async function assertWorkspaceSession(expectedGeneration = serviceGeneration) {
    if (!client || !workspaceId || expectedGeneration !== serviceGeneration) throw new Error('Sesi workspace berubah. Operasi dibatalkan.');
    const currentClient = client;
    const currentWorkspaceId = workspaceId;
    const { data: authData, error: authError } = await currentClient.auth.getUser();
    if (expectedGeneration !== serviceGeneration || currentClient !== client || currentWorkspaceId !== workspaceId) throw new Error('Sesi workspace berubah. Operasi dibatalkan.');
    if (authError || !authData?.user?.id) throw new Error('Sesi akun tidak valid. Silakan masuk kembali.');
    const context = root.AppAuth?.getContext?.();
    if (!context || context.userId !== authData.user.id || context.workspaceId !== currentWorkspaceId) throw new Error('Identitas akun dan workspace tidak cocok. Operasi diblokir.');
    if (context.role !== 'developer') {
      const { data: membership, error: membershipError } = await currentClient.from('workspace_memberships')
        .select('workspace_id').eq('user_id', authData.user.id).eq('workspace_id', currentWorkspaceId).maybeSingle();
      if (expectedGeneration !== serviceGeneration || currentClient !== client || currentWorkspaceId !== workspaceId) throw new Error('Sesi workspace berubah. Operasi dibatalkan.');
      if (membershipError || !membership) throw new Error('Akses ditolak: akun bukan anggota workspace aktif.');
    }
    return { workspaceId: currentWorkspaceId, generation: expectedGeneration };
  }

  async function initialize(supabaseClient, selectedWorkspaceId) {
    if (!supabaseClient || !selectedWorkspaceId) {
      throw new Error('Workspace akun tidak ditemukan. Hubungi Developer.');
    }
    serviceGeneration += 1;
    client = supabaseClient;
    workspaceId = selectedWorkspaceId;
    ready = false;
    await assertWorkspaceSession(serviceGeneration);
    ready = true;
    return load();
  }

  // The database API returns at most 1,000 rows per request, so lists are read
  // page by page. The order must end on id, or a row can land on two pages or none.
  async function readAllPages(buildQuery, generation) {
    const pageSize = 1000;
    const rows = [];
    for (let offset = 0; ; offset += pageSize) {
      const { data, error } = await buildQuery().range(offset, offset + pageSize - 1);
      if (error) throw error;
      rows.push(...(data || []));
      if (!data || data.length < pageSize) return rows;
      // Checked before each next page; the caller checks once more after the last one.
      await assertWorkspaceSession(generation);
    }
  }

  function loadGuestRows(start, end, generation) {
    return readAllPages(() => {
      let query = client.from('guests')
        .select('id,ticket,service_date,guest_name,pack,phone,smoking,status,created_at,resolved_at,seated_at,table_label,reservation_id,updated_at')
        .eq('workspace_id', workspaceId)
        .gte('service_date', start);
      if (end) query = query.lte('service_date', end);
      return query.order('created_at', { ascending: true }).order('id', { ascending: true });
    }, generation);
  }

  function loadReservationRows(start, end, generation) {
    return readAllPages(() => {
      let query = client.from('reservations')
        .select('id,code,reservation_date,reservation_time,guest_name,pack,phone,smoking,note,table_label,status,created_at,updated_at')
        .eq('workspace_id', workspaceId);
      if (start) query = query.gte('reservation_date', start);
      if (end) query = query.lte('reservation_date', end);
      return query
        .order('reservation_date', { ascending: true })
        .order('reservation_time', { ascending: true })
        .order('id', { ascending: true });
    }, generation);
  }

  // Startup reads the 60-day guest window and every reservation, since the reservation
  // calendar can open any past month. The 60 s refresh passes `since` and re-reads only
  // from that day on; older rows keep their startup copy until the page is reloaded.
  // shortcut: startup still reads every reservation ever made; load calendar months on demand once that gets slow.
  async function load(options) {
    requireReady();
    const writesBefore = pendingWrites ? null : writesStarted;
    const guard = await assertWorkspaceSession();
    const since = options?.since || null;
    const windowStart = since || loadWindowStart();
    const [guestRows, reservationRows, settingResult] = await Promise.all([
      loadGuestRows(windowStart, null, guard.generation),
      loadReservationRows(since, null, guard.generation),
      client.from('workspace_settings')
        .select('setting_value')
        .eq('workspace_id', workspaceId)
        .eq('setting_key', 'guest_operations')
        .maybeSingle()
    ]);

    if (settingResult.error) throw settingResult.error;
    // A refresh checks the session once, up front: track() and its caller drop the result if the session changed meanwhile.
    if (!since) await assertWorkspaceSession(guard.generation);

    const windowEnd = dayString(new Date());
    const versionsFrom = rows => new Map((rows || [])
      .filter(row => row.updated_at)
      .map(row => [row.id, Date.parse(row.updated_at)]));

    const guests = guestRows.map(mapGuest);
    const reservations = reservationRows.map(mapReservation);
    const reservationsById = new Map(reservations.map(reservation => [reservation.id, reservation]));

    guests.forEach(guest => {
      if (!guest.reservationId) return;
      const reservation = reservationsById.get(guest.reservationId);
      if (!reservation) return;
      guest.reservationCode = reservation.code;
      guest.reservationTable = reservation.table;
      reservation.guestId = guest.id;
    });

    const freshGuestRows = new Map(guests.map(guest => {
      const record = guestRecord(guest);
      return [guest.id, recordFingerprint(record)];
    }));
    const freshReservationRows = new Map(reservations.map(reservation => {
      const record = reservationRecord(reservation);
      return [reservation.id, recordFingerprint(record)];
    }));
    const loadedSettings = settingResult.data?.setting_value;
    const settingsFingerprint = settingResult.data
      ? JSON.stringify({ seatingDurationMinutes: Number(loadedSettings?.seatingDurationMinutes) || 90 })
      : null;

    // Record what was read as this device's saved copy; each save compares its rows against it.
    function track() {
      if (since) {
        markLoadedRange(windowStart, windowEnd);
        versionsFrom(guestRows).forEach((value, id) => guestVersions.set(id, value));
        versionsFrom(reservationRows).forEach((value, id) => reservationVersions.set(id, value));
        freshGuestRows.forEach((value, id) => persistedGuestRows.set(id, value));
        freshReservationRows.forEach((value, id) => persistedReservationRows.set(id, value));
      } else {
        loadedRanges = [{ start: windowStart, end: windowEnd }];
        guestVersions = versionsFrom(guestRows);
        reservationVersions = versionsFrom(reservationRows);
        persistedGuestRows = freshGuestRows;
        persistedReservationRows = freshReservationRows;
      }
      persistedSettingsFingerprint = settingsFingerprint;
    }

    const counters = {};
    guests.forEach(guest => {
      const number = Number(String(guest.ticket).split('-').pop()) || 0;
      counters[guest.day] = Math.max(counters[guest.day] || 0, number);
    });
    const reservationCounters = {};
    reservations.forEach(reservation => {
      const number = Number(String(reservation.code).split('-').pop()) || 0;
      reservationCounters[reservation.date] = Math.max(reservationCounters[reservation.date] || 0, number);
    });

    const settings = settingResult.data?.setting_value || {};
    const result = {
      guests,
      reservations,
      counters,
      reservationCounters,
      settings: {
        seatingDurationMinutes: Number(settings.seatingDurationMinutes) || 90
      }
    };
    if (!since) {
      track();
      return result;
    }
    // A refresh leaves the record to its caller, which runs track() in the same step that puts
    // these rows on screen. Recorded any earlier, a save made from the older rows still on screen
    // would pass the conflict check and write them back over newer data. It refuses when a save
    // overlapped this read, since the rows may predate that save; the next refresh reads them again.
    result.track = () => {
      if (guard.generation !== serviceGeneration || writesBefore !== writesStarted) return false;
      track();
      return true;
    };
    return result;
  }

  // Loads one older date range on demand so the 60-day window covers the
  // screens without throwing away history the user asked to see.
  async function loadRange(start, end) {
    requireReady();
    const guard = await assertWorkspaceSession();
    const [guestRows, reservationRows] = await Promise.all([
      loadGuestRows(start, end, guard.generation),
      loadReservationRows(start, end, guard.generation)
    ]);
    await assertWorkspaceSession(guard.generation);
    markLoadedRange(start, end);

    const guests = guestRows.map(mapGuest);
    const reservations = reservationRows.map(mapReservation);
    const reservationsById = new Map(reservations.map(reservation => [reservation.id, reservation]));
    guests.forEach(guest => {
      const reservation = reservationsById.get(guest.reservationId);
      if (!reservation) return;
      guest.reservationCode = reservation.code;
      guest.reservationTable = reservation.table;
      reservation.guestId = guest.id;
    });

    // Track only rows not tracked yet. A row already on screen keeps the version of the copy
    // it shows; a newer version here would let a save of that older copy overwrite newer data.
    guests.forEach((guest, index) => {
      if (persistedGuestRows.has(guest.id)) return;
      persistedGuestRows.set(guest.id, recordFingerprint(guestRecord(guest)));
      if (guestRows[index].updated_at) guestVersions.set(guest.id, Date.parse(guestRows[index].updated_at));
    });
    reservations.forEach((reservation, index) => {
      if (persistedReservationRows.has(reservation.id)) return;
      persistedReservationRows.set(reservation.id, recordFingerprint(reservationRecord(reservation)));
      if (reservationRows[index].updated_at) reservationVersions.set(reservation.id, Date.parse(reservationRows[index].updated_at));
    });
    return guests;
  }

  async function loadGuestAudit(guestId) {
    requireReady();
    const guard = await assertWorkspaceSession();
    const { data, error } = await client.from('guest_status_history')
      .select('changed_at,label,detail,reason')
      .eq('workspace_id', workspaceId)
      .eq('guest_id', guestId)
      .order('changed_at', { ascending: true });
    if (error) throw error;
    await assertWorkspaceSession(guard.generation);
    return (data || []).map(item => ({
      at: toMs(item.changed_at),
      label: item.label,
      detail: item.detail || '',
      reason: item.reason || ''
    }));
  }

  // Guests saved as "Langsung duduk": the insert trigger writes this history label only then.
  // The window is a day wider on each side; the caller matches ids against its own month.
  async function loadDirectSeatGuestIds(start, end) {
    requireReady();
    const guard = await assertWorkspaceSession();
    const day = 86400000;
    const from = new Date(Date.parse(start + 'T00:00:00Z') - day).toISOString();
    const to = new Date(Date.parse(end + 'T00:00:00Z') + 2 * day).toISOString();
    const ids = [];
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await client.from('guest_status_history')
        .select('guest_id')
        .eq('workspace_id', workspaceId)
        .eq('label', 'Langsung Duduk')
        .gte('changed_at', from)
        .lt('changed_at', to)
        .order('id', { ascending: true })
        .range(offset, offset + 999);
      if (error) throw error;
      await assertWorkspaceSession(guard.generation);
      ids.push(...(data || []).map(row => row.guest_id));
      if (!data || data.length < 1000) return ids;
    }
  }

  async function nextTicket(day) {
    requireReady();
    const guard = await assertWorkspaceSession();
    const { data, error } = await client.rpc('next_guest_ticket', {
      p_workspace_id: workspaceId,
      p_service_date: day
    });
    if (error) throw error;
    await assertWorkspaceSession(guard.generation);
    return data;
  }

  async function nextReservationCode(day) {
    requireReady();
    const guard = await assertWorkspaceSession();
    const { data, error } = await client.rpc('next_reservation_code', {
      p_workspace_id: workspaceId,
      p_service_date: day
    });
    if (error) throw error;
    await assertWorkspaceSession(guard.generation);
    return data;
  }

  function enqueue(run) {
    pendingWrites += 1;
    writesStarted += 1;
    const operation = writeQueue.catch(() => undefined).then(run).finally(() => {
      pendingWrites = Math.max(0, pendingWrites - 1);
    });
    writeQueue = operation;
    return operation;
  }

  async function readVersions(table, ids) {
    const { data, error } = await client.from(table)
      .select('id,updated_at')
      .eq('workspace_id', workspaceId)
      .in('id', ids);
    if (error) throw error;
    return new Map((data || []).map(row => [row.id, Date.parse(row.updated_at)]));
  }

  // One extra read per changed table; the write itself stays a single upsert.
  async function staleRowIds(table, records, versions) {
    const ids = records.map(record => record.id).filter(id => versions.has(id));
    if (!ids.length) return [];
    const current = await readVersions(table, ids);
    // shortcut: the check and the write are two requests, so a save landing in
    // that gap is not detected; move the guard into the database if that matters.
    return ids.filter(id => current.get(id) !== versions.get(id));
  }

  function staleWriteError() {
    const conflict = new Error('Data sudah diubah di perangkat lain.');
    conflict.code = 'stale_write';
    return conflict;
  }

  function persist(state) {
    requireReady();
    const requestedGeneration = serviceGeneration;
    // Snapshot now: a background refresh can replace the live state while the
    // session checks run, and the queued write must keep what the user acted on.
    const reservations = (state.reservations || []).map(reservationRecord);
    const guests = (state.guests || []).map(guestRecord);
    const settingValue = {
      seatingDurationMinutes: Number(state.settings?.seatingDurationMinutes) || 90
    };
    const run = async () => {
      const guard = await assertWorkspaceSession(requestedGeneration);
      const changedReservations = reservations.filter(record =>
        persistedReservationRows.get(record.id) !== recordFingerprint(record)
      );
      const changedGuests = guests.filter(record =>
        persistedGuestRows.get(record.id) !== recordFingerprint(record)
      );

      await assertWorkspaceSession(guard.generation);
      const stale =
        (await staleRowIds('reservations', changedReservations, reservationVersions)).length +
        (await staleRowIds('guests', changedGuests, guestVersions)).length;
      if (stale) throw staleWriteError();
      if (changedReservations.length) {
        const stamp = new Date().toISOString();
        const rows = changedReservations.map(record => ({ ...record, updated_at: stamp }));
        const result = await client.from('reservations').upsert(rows, { onConflict: 'id' });
        if (result.error) throw result.error;
        changedReservations.forEach(record => {
          persistedReservationRows.set(record.id, recordFingerprint(record));
          reservationVersions.set(record.id, Date.parse(stamp));
        });
      }
      await assertWorkspaceSession(guard.generation);
      if (changedGuests.length) {
        const stamp = new Date().toISOString();
        const rows = changedGuests.map(record => ({ ...record, updated_at: stamp }));
        const result = await client.from('guests').upsert(rows, { onConflict: 'id' });
        if (result.error) throw result.error;
        changedGuests.forEach(record => {
          persistedGuestRows.set(record.id, recordFingerprint(record));
          guestVersions.set(record.id, Date.parse(stamp));
        });
      }
      await assertWorkspaceSession(guard.generation);
      if (root.AppAuth?.getContext()?.role !== 'service') {
        const settingFingerprint = JSON.stringify(settingValue);
        if (settingFingerprint !== persistedSettingsFingerprint) {
          const setting = await client.from('workspace_settings').upsert({
            workspace_id: workspaceId,
            setting_key: 'guest_operations',
            setting_value: settingValue,
            updated_at: new Date().toISOString()
          }, { onConflict: 'workspace_id,setting_key' });
          if (setting.error) throw setting.error;
          persistedSettingsFingerprint = settingFingerprint;
        }
      }
    };

    return enqueue(run);
  }

  async function seatReservation(reservationId, tableLabel) {
    requireReady();

    const normalizedTable = String(tableLabel || '').trim();
    if (!reservationId || !normalizedTable || normalizedTable.length > 80) {
      throw new Error('Nomor atau nama meja belum sesuai.');
    }

    const requestedGeneration = serviceGeneration;
    const run = async () => {
      const guard = await assertWorkspaceSession(requestedGeneration);
      const { data, error } = await client.rpc('seat_guest_reservation', {
        p_reservation_id: reservationId,
        p_table_label: normalizedTable
      });
      if (error) throw error;
      await assertWorkspaceSession(guard.generation);

      if (!data?.guest || !data?.reservation ||
          data.guest.workspace_id !== guard.workspaceId ||
          data.reservation.workspace_id !== guard.workspaceId ||
          data.guest.reservation_id !== reservationId ||
          data.reservation.id !== reservationId) {
        throw new Error('Respons dudukkan reservasi tidak cocok dengan workspace aktif.');
      }

      const guest = mapGuest(data.guest);
      const reservation = mapReservation(data.reservation);
      guest.reservationCode = reservation.code;
      guest.reservationTable = reservation.table || guest.tableLabel;
      reservation.guestId = guest.id;

      persistedGuestRows.set(guest.id, recordFingerprint(guestRecord(guest)));
      persistedReservationRows.set(reservation.id, recordFingerprint(reservationRecord(reservation)));
      // The RPC moved updated_at; without the new versions the next save of these rows looks stale.
      if (data.guest.updated_at) guestVersions.set(guest.id, Date.parse(data.guest.updated_at));
      if (data.reservation.updated_at) reservationVersions.set(reservation.id, Date.parse(data.reservation.updated_at));

      return {
        guest,
        reservation,
        created: data.created === true
      };
    };

    return enqueue(run);
  }

  async function loadReservationAudit(reservationId) {
    requireReady();
    const guard = await assertWorkspaceSession();
    const { data, error } = await client.from('reservation_edit_history')
      .select('before_data,after_data,edited_by,edited_at')
      .eq('workspace_id', workspaceId).eq('reservation_id', reservationId)
      .order('edited_at', { ascending: false });
    if (error) throw error;
    await assertWorkspaceSession(guard.generation);
    return (data || []).map(item => {
      const before=item.before_data||{},after=item.after_data||{};
      const labels={guest_name:'Nama',pack:'Pack',reservation_date:'Tanggal',reservation_time:'Jam',phone:'WhatsApp',smoking:'Smoking',note:'Catatan'};
      const changes=Object.keys(labels).filter(key=>before[key]!==after[key]).map(key=>labels[key]+': '+(before[key]??'—')+' → '+(after[key]??'—'));
      return {at:toMs(item.edited_at),summary:changes.join(' · ')};
    });
  }

  async function correctGuest(guest, reason) {
    requireReady();
    if (!guest?.id) throw new Error('Data tamu tidak valid.');
    const normalizedReason = String(reason || '').trim();
    if (!normalizedReason || normalizedReason.length > 500) {
      throw new Error('Alasan koreksi wajib diisi (maksimal 500 karakter).');
    }

    // Queued like any save, so a refresh never puts rows read before this correction on screen.
    const requestedGeneration = serviceGeneration;
    const record = guestRecord(guest);
    return enqueue(async () => {
      const guard = await assertWorkspaceSession(requestedGeneration);
      // The refresh skips days before yesterday, so this copy can be older than the database's;
      // the RPC writes name, pack and phone together and would undo another device's correction.
      if ((await staleRowIds('guests', [record], guestVersions)).length) throw staleWriteError();
      const { error } = await client.rpc('correct_guest_with_reason', {
        p_guest_id: record.id,
        p_guest_name: record.guest_name,
        p_pack: record.pack,
        p_phone: record.phone,
        p_reason: normalizedReason
      });
      if (error) throw error;
      // The RPC moved updated_at but returns nothing, so read it back for the next save's check.
      // The correction itself is saved, so a failed read must not report it as failed.
      const fresh = await readVersions('guests', [record.id]).catch(() => new Map());
      await assertWorkspaceSession(guard.generation);
      persistedGuestRows.set(record.id, recordFingerprint(record));
      if (fresh.has(record.id)) guestVersions.set(record.id, fresh.get(record.id));
    });
  }

  function reset() {
    serviceGeneration += 1;
    client = null;
    workspaceId = null;
    ready = false;
    writeQueue = Promise.resolve();
    pendingWrites = 0;
    persistedGuestRows = new Map();
    persistedReservationRows = new Map();
    guestVersions = new Map();
    reservationVersions = new Map();
    loadedRanges = [];
    persistedSettingsFingerprint = null;
  }

  root.GuestOpsService = {
    initialize,
    reset,
    load,
    loadRange,
    covers,
    loadGuestAudit,
    loadReservationAudit,
    loadDirectSeatGuestIds,
    persist,
    correctGuest,
    nextTicket,
    nextReservationCode,
    seatReservation,
    isReady: () => ready,
    isWriting: () => pendingWrites > 0,
    workspaceId: () => workspaceId
  };
})(window);
