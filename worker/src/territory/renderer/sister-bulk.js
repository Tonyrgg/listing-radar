export function createSisterBulk({api,escape,snapshot}) {
  const $=id=>document.getElementById(id), dialog=$('sister-bulk-dialog');
  let timer, loading = false, lastQueue, data, scope = 'all', page = 0;
  const pageSize = 50;
  const label=s=>`${s.name} · ${s.locality} [${s.id}]`;
  const act=fn=>async event=>{event?.preventDefault();try{$('sister-bulk-feedback').textContent='';await fn();await refresh();}catch(error){$('sister-bulk-feedback').textContent=error.message.replace(/^Error invoking remote method '[^']+': Error: /,"");}};
  async function refresh(){
    if(!dialog.open||loading)return;
    loading=true;
    try {
      const next = await api.sisterQueue();
      if (!dialog.open) return;
      const version = JSON.stringify(next);
      if (version === lastQueue) return;
      if (lastQueue === undefined || (next.active && !data?.active)) {
        scope = next.active ? 'attention' : 'all';
        page = 0;
      }
      lastQueue = version;
      data = next;
      render();
    } finally { loading = false; }
  }
  function editRow(row, entry) {
    const cell = row.querySelector('[data-sister-voices]');
    const form = document.createElement('form');
    form.innerHTML = '<div data-voice-fields></div><div class="form-actions"><button type="button" data-add-voice>Aggiungi voce SISTER</button><button type="submit" class="primary">Salva</button><button type="button" data-cancel>Annulla</button></div><p role="status"></p>';
    const fields = form.querySelector('[data-voice-fields]');
    const feedback = form.querySelector('[role="status"]');
    const add = form.querySelector('[data-add-voice]');
    const addVoice = (pair = {searchText:'',resultName:''}) => {
      const field = document.createElement('div');
      field.className = 'sister-voice-fields';
      field.innerHTML = '<label>Parola chiave<input data-keyword maxlength="200" required></label><label>Voce SISTER<input data-name maxlength="200" required></label><button type="button">Rimuovi voce</button>';
      field.querySelector('[data-keyword]').value = pair.searchText;
      field.querySelector('[data-name]').value = pair.resultName;
      field.querySelector('button').onclick = () => { field.remove(); updateControls(); };
      fields.append(field);
      updateControls();
      return field;
    };
    function updateControls() {
      add.disabled = fields.children.length >= 13;
      for (const field of fields.children) field.querySelector('button').disabled = fields.children.length === 1;
    }
    for (const search of [entry, ...(entry.additionalSearches ?? [])]) addVoice(search);
    add.onclick = () => addVoice().querySelector('input').focus();
    form.querySelector('[data-cancel]').onclick = () => { row.dataset.markup = ''; render(); };
    form.onsubmit = async event => {
      event.preventDefault();
      const [primary, ...additionalSearches] = Array.from(fields.children, field => ({
        searchText: field.querySelector('[data-keyword]').value,
        resultName: field.querySelector('[data-name]').value,
      }));
      form.querySelector('[type="submit"]').disabled = true;
      try {
        await api.sisterQueuePut({streetId:entry.streetId,search:{...primary,additionalSearches}});
        row.dataset.markup = '';
        render();
        await refresh();
      } catch (error) {
        feedback.textContent = error.message.replace(/^Error invoking remote method '[^']+': Error: /, "");
        form.querySelector('[type="submit"]').disabled = false;
      }
    };
    // Keep the remaining cells and their column widths intact during editing.
    cell.append(form);
    cell.querySelector('[data-voice-summary]').hidden = true;
    row.querySelector('[data-sister-edit]').disabled = true;
    form.querySelector('input').focus();
  }
  function render() {
    const attention = data.entries.filter(entry => entry.status === 'paused');
    const complete = data.entries.filter(entry => entry.status === 'completed');
    const pending = data.entries.filter(entry => entry.status === 'ready');
    const running = data.entries.find(entry => entry.status === 'running');
    const current = $('sister-bulk-current');
    current.hidden = !running;
    if (running) {
      const progress = running.total > 0 ? '<progress max="' + running.total + '" value="' + running.handled + '" aria-label="Unità lette"></progress>' : '';
      const html = '<strong>In acquisizione · ' + escape(running.name) + '</strong><span class="meta">' + running.handled + (running.total === null ? ' unità lette' : ' / ' + running.total + ' unità lette') + '</span>' + progress + (pending[0] ? '<span class="meta">Prossima · ' + escape(pending[0].name) + '</span>' : '');
      if (current.dataset.markup !== html) { current.innerHTML = html; current.dataset.markup = html; }
    }
    const groups = [['all','Tutte',data.entries], ['pending','In attesa',pending], ['attention','Da riprendere',attention], ['complete','Acquisite',complete]];
    const rows = groups.find(([id]) => id === scope)[2];
    page = Math.min(page, Math.max(0, Math.ceil(rows.length / pageSize) - 1));
    const start = page * pageSize;
    const scopes = $('sister-bulk-scopes');
    if (!scopes.children.length) {
      for (const [id] of groups) {
        const button = document.createElement('button');
        button.type = 'button';
        button.onclick = () => { scope = id; page = 0; render(); };
        scopes.append(button);
      }
    }
    groups.forEach(([id,label,entries],index) => {
      const button = scopes.children[index];
      const name = label + ' (' + entries.length + ')';
      if (button.textContent !== name) button.textContent = name;
      button.setAttribute('aria-pressed', String(scope === id));
    });
    const body = $('sister-bulk-rows');
    const visible = rows.slice(start, start + pageSize);
    const visibleKeys = new Set(visible.map(entry => entry.streetId));
    for (const row of Array.from(body.rows)) {
      if (!visibleKeys.has(row.dataset.street)) row.remove();
    }
    const mounted = new Map(Array.from(body.rows).map(row => [row.dataset.street,row]));
    const states = {ready:'Pronta',running:'In acquisizione',paused:'Da riprendere',completed:'Acquisita'};
    visible.forEach((entry,index) => {
      const row = mounted.get(entry.streetId) ?? document.createElement('tr');
      row.dataset.street = entry.streetId;
      const html = `<td><strong>${escape(entry.name)}</strong><small>${escape(entry.municipality)}</small></td><td>${[entry,...(entry.additionalSearches??[])].map(search=>`<div>${escape(search.searchText)}</div>`).join('')}</td><td data-sister-voices><div data-voice-summary>${[entry,...(entry.additionalSearches??[])].map(search=>`<div>${escape(search.resultName)}</div>`).join('')}${entry.matchedName&&entry.matchedName!==entry.resultName?`<small>Trovata: ${escape(entry.matchedName)}</small>`:''}</div></td><td><strong>${entry.status==='paused'&&entry.needsStreetReview?'Via da verificare':states[entry.status]}</strong> · ${entry.handled}${entry.total!==null?'/'+entry.total:''}${entry.anomalies?`<small>${entry.anomalies} righe da verificare</small>`:''}${entry.error?`<small>${escape(entry.error)}</small>`:''}</td><td>${entry.canEdit?`<button data-no-icon data-sister-edit ${data.active?'disabled':''}>Modifica</button>`:''}<button data-no-icon data-sister-remove ${data.active?'disabled':''}>Rimuovi</button></td>`;
      if (row.dataset.markup !== html) {
        row.innerHTML = html;
        row.dataset.markup = html;
        row.querySelector('[data-sister-remove]').onclick = act(() => api.sisterQueueRemove(entry.streetId));
        const edit = row.querySelector('[data-sister-edit]');
        if (edit) edit.onclick = () => editRow(row, entry);
      }
      if (body.rows[index] !== row) body.insertBefore(row, body.rows[index] || null);
    });
    if (!visible.length) body.innerHTML = '<tr><td colspan="5">' + (data.entries.length ? 'Nessuna via in questo stato.' : 'Aggiungi una via da qui o un’intera zona da «Vie per zona».') + '</td></tr>';
    const pager = $('sister-bulk-pager');
    if (!pager.children.length) {
      pager.innerHTML = '<button>Precedente</button><span class="meta" role="status"></span><button>Successiva</button>';
      pager.firstElementChild.onclick = () => { page--; render(); };
      pager.lastElementChild.onclick = () => { page++; render(); };
    }
    pager.hidden = rows.length <= pageSize;
    pager.firstElementChild.disabled = page === 0;
    pager.lastElementChild.disabled = start + pageSize >= rows.length;
    const range = (start + 1) + '–' + Math.min(start + pageSize,rows.length) + ' di ' + rows.length;
    if (pager.children[1].textContent !== range) pager.children[1].textContent = range;
      const completed=data.entries.filter(e=>e.status==='completed').length;
      const reviews=data.entries.filter(e=>e.status==='paused'&&e.needsStreetReview).length;
      $('sister-bulk-summary').textContent=`${completed}/${data.entries.length} vie acquisite${reviews?` · ${reviews} vie da verificare`:''}${data.active?' · giro in corso':''}${data.entries.some(e=>e.anomalies)?` · ${data.entries.reduce((sum,e)=>sum+(e.anomalies||0),0)} immobili da verificare`:''}`;
      $('sister-bulk-start').textContent=reviews>0&&completed+reviews===data.entries.length?'Riprova vie da verificare':'Avvia / riprendi il giro';
      $('sister-bulk-start').disabled=data.active||completed===data.entries.length;
      $('sister-bulk-pause').disabled=!data.active;
      $('sister-bulk-clear').disabled=data.active||!data.entries.length;
      for(const control of $('sister-bulk-form').elements)control.disabled=data.active;
  }
  $('sister-bulk-open').onclick=act(async()=>{
    if(!snapshot())throw Error('Attendi il caricamento delle vie');
    $('sister-bulk-streets').innerHTML=snapshot().streets.filter(s=>!s.linkedOfficialId&&!s.needsReview).map(s=>`<option value="${escape(label(s))}"></option>`).join('');
    lastQueue=undefined;dialog.showModal();clearInterval(timer);timer=setInterval(()=>refresh().catch(e=>{$('sister-bulk-feedback').textContent=e.message;}),2000);
  });
  $('sister-bulk-close').onclick=()=>dialog.close();
  dialog.addEventListener('close',()=>clearInterval(timer));
  $('sister-bulk-street').onchange=()=>{
    const s=snapshot().streets.find(s=>label(s)===$('sister-bulk-street').value);
    if(s){$('sister-bulk-keyword').value='';$('sister-bulk-name').value=s.sisterName;}
  };
  $('sister-bulk-form').onsubmit=act(async()=>{
    const street=snapshot().streets.find(s=>label(s)===$('sister-bulk-street').value);
    if(!street)throw Error('Seleziona una via dall’elenco');
    if(data?.entries.some(entry=>entry.streetId===street.id))throw Error('La via è già in coda. Usa Modifica sulla sua riga.');
    await api.sisterQueuePut({streetId:street.id,search:{searchText:$('sister-bulk-keyword').value,resultName:$('sister-bulk-name').value}});
    $('sister-bulk-form').reset();
  });
  $('sister-bulk-start').onclick=act(()=>api.sisterQueueStart());
  $('sister-bulk-pause').onclick=act(()=>api.pause());
  $('sister-bulk-clear').onclick=act(async()=>{
    const button=$('sister-bulk-clear');
    button.disabled=true;
    try{
      const removed=await api.sisterQueueClear();
      if(removed)$('sister-bulk-feedback').textContent=removed===1?'Via rimossa dalla coda.':`${removed} vie rimosse dalla coda.`;
    }finally{lastQueue=undefined;await refresh();}
  });
}
