/* Talli Parking — "Host your driveway" application

   The form on host-your-driveway.html. It goes to the same submit-contact
   edge function as the homepage message form, with topic "host" and the
   address, so it is stored, emailed to Andrew, and listed on the gate
   screen's Insights tab. submit_contact() holds the rules; the checks
   here only save a round trip.
 */
(function () {
  'use strict';

  var CFG = window.TALLI;
  var form = document.getElementById('host-form');
  if (!CFG || !form) return;
  var el = function (id) { return document.getElementById(id); };

  function fail(message, field) {
    var box = el('host-error');
    box.textContent = message;
    box.hidden = false;
    if (field) el(field).focus();
  }

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    el('host-error').hidden = true;

    var address = el('host-address').value.trim();
    var name = el('host-name').value.trim();
    var email = el('host-email').value.trim();
    var phone = el('host-phone').value.trim();
    var note = el('host-note').value.trim();

    if (!address) { fail('Tell us the address of the driveway.', 'host-address'); return; }
    if (!email) { fail('Leave an email so we can reply.', 'host-email'); return; }
    if (!phone) { fail('Leave a mobile number so Andrew can arrange a time to look.', 'host-phone'); return; }

    var button = el('host-submit');
    button.disabled = true;

    fetch(CFG.supabaseUrl + '/functions/v1/submit-contact', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: CFG.anonKey,
        Authorization: 'Bearer ' + CFG.anonKey,
      },
      body: JSON.stringify({
        topic: 'host',
        address: address,
        name: name,
        email: email,
        phone: phone,
        // The table needs a message; a bare application says so.
        message: note || 'Host application (no note)',
        website: el('host-website').value,
      }),
    })
      .then(function (res) {
        return res.json().catch(function () { return {}; })
          .then(function (data) { return { ok: res.ok, data: data }; });
      })
      .then(function (r) {
        if (!r.ok) throw new Error(r.data.error || 'Could not send that just then.');
        form.hidden = true;
        el('host-done').hidden = false;
      })
      .catch(function (err) {
        fail((err.message || 'Could not send that just then.') +
          ' You can also email bookings@talli.co.nz.');
      })
      .finally(function () { button.disabled = false; });
  });
})();
