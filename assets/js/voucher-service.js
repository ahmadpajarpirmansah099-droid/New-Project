/* QR Voucher: thin wrappers over the voucher_* RPCs (migration 20261208100000) and the private template bucket. */
(function () {
  const BUCKET = 'voucher-templates';
  const client = () => window.AppAuth?.getClient();
  const context = () => window.AppAuth?.getContext() || {};

  async function rpc(name, args) {
    const { data, error } = await client().rpc(name, args);
    if (error) throw error;
    return data;
  }

  // Recorded with each redeem and bind. The key keeps its old User Monitoring name so devices keep the id they already have.
  function deviceId() {
    const key = 'user_monitoring_device_id_v1';
    try {
      let id = localStorage.getItem(key) || '';
      if (!/^[0-9a-f-]{36}$/i.test(id)) localStorage.setItem(key, id = crypto.randomUUID());
      return id;
    } catch (error) {
      return null; // storage blocked: the RPCs accept a missing device id
    }
  }

  const ws = () => context().workspaceId;
  const requestId = () => crypto.randomUUID();
  const imageUrls = new Map();

  window.VoucherService = {
    workspaceId: ws,
    isDeveloper: () => Boolean(context().isGlobalDeveloper),
    requestId,
    categories: () => rpc('voucher_categories_list', { p_workspace_id: ws() }),
    saveCategory: c => rpc('voucher_category_save', {
      p_workspace_id: ws(), p_id: c.id || null, p_name: c.name, p_prefix: c.prefix,
      p_is_active: c.is_active, p_is_default_manual: c.is_default_manual
    }),
    templates: () => rpc('voucher_templates_list', { p_workspace_id: ws() }),
    templateVersion: id => rpc('voucher_template_version', { p_version_id: id }),
    saveTemplate: t => rpc('voucher_template_save', {
      p_workspace_id: ws(), p_template_id: t.template_id || null, p_name: t.name, p_image_path: t.image_path,
      p_image_width_px: t.w_px, p_image_height_px: t.h_px, p_print_width_cm: t.w_cm, p_print_height_cm: t.h_cm,
      p_qr_x_pct: t.qr_x_pct, p_qr_y_pct: t.qr_y_pct, p_qr_size_cm: t.qr_size_cm, p_show_short_code: t.show_short_code
    }),
    setTemplateActive: (id, active) => rpc('voucher_template_set_active', { p_template_id: id, p_is_active: active }),
    deleteTemplate: id => rpc('voucher_template_delete', { p_workspace_id: ws(), p_template_id: id }),
    batches: () => rpc('voucher_batches_list', { p_workspace_id: ws() }),
    createBatch: (b, key) => rpc('voucher_batch_create', {
      p_workspace_id: ws(), p_category_id: b.category_id, p_template_version_id: b.template_version_id,
      p_quantity: b.quantity, p_valid_from: b.valid_from, p_valid_until: b.valid_until, p_request_id: key
    }),
    list: (f, offset, limit) => rpc('voucher_list', {
      p_workspace_id: ws(), p_status: f.status || null, p_category_id: f.category_id || null,
      p_batch_id: f.batch_id || null, p_limit: limit || 50, p_offset: offset || 0
    }),
    detail: id => rpc('voucher_detail', { p_voucher_id: id }),
    reveal: (ids, purpose, channel) => rpc('voucher_reveal', { p_voucher_ids: ids, p_purpose: purpose, p_channel: channel || null }),
    voidOne: (id, reason, key) => rpc('voucher_void', { p_voucher_id: id, p_reason: reason, p_request_id: key }),
    voidBatch: (id, reason, key) => rpc('voucher_void_batch', { p_batch_id: id, p_reason: reason, p_request_id: key }),
    undoRedeem: (id, reason, key) => rpc('voucher_undo_redeem', { p_voucher_id: id, p_reason: reason, p_request_id: key }),
    setValidity: (id, from, until, reason, key) => rpc('voucher_set_validity', {
      p_voucher_id: id, p_valid_from: from, p_valid_until: until, p_reason: reason, p_request_id: key
    }),
    forGuest: guestId => rpc('voucher_for_guest', { p_workspace_id: ws(), p_guest_id: guestId }),
    preview: (code, prefix) => rpc('voucher_preview', { p_workspace_id: ws(), p_code: code, p_prefix: prefix || null }),
    redeem: (code, prefix, guestId, key) => rpc('voucher_redeem', {
      p_workspace_id: ws(), p_code: code, p_prefix: prefix || null, p_guest_id: guestId, p_request_id: key, p_device_id: deviceId()
    }),
    bind: (code, prefix, reservationId, key) => rpc('voucher_bind', {
      p_workspace_id: ws(), p_code: code, p_prefix: prefix || null, p_reservation_id: reservationId, p_request_id: key, p_device_id: deviceId()
    }),

    async uploadTemplateImage(file) {
      const ext = file.type === 'image/png' ? 'png' : 'jpg';
      const path = ws() + '/' + crypto.randomUUID() + '.' + ext;
      const { error } = await client().storage.from(BUCKET).upload(path, file, { contentType: file.type, upsert: false });
      if (error) throw error;
      return path;
    },
    // The bucket is private and the CSP only allows blob: images, so images come down as blobs.
    async templateImageUrl(path) {
      if (imageUrls.has(path)) return imageUrls.get(path);
      const { data, error } = await client().storage.from(BUCKET).download(path);
      if (error) throw error;
      const url = URL.createObjectURL(data);
      imageUrls.set(path, url);
      return url;
    }
  };
})();
