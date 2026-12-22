// Use an in-page list rather than Safari's keyboard-dependent datalist UI.
export function setupDepartureOptions(form,prefix='dep') {
  const popup=document.createElement('div');
  popup.id=`${prefix}-options-popup`;
  popup.className='dep-options-popup';
  popup.setAttribute('role','listbox');
  popup.hidden=true;
  document.body.append(popup);
  const fields=new Map();
  let active=null,query='',selected=-1,choices=[];

  function close() {
    active?.setAttribute('aria-expanded','false');
    active?.removeAttribute('aria-activedescendant');
    active=null;popup.hidden=true;
  }
  function position() {
    if(!active || !active.getClientRects().length){close();return;}
    const rect=active.getBoundingClientRect(),viewport=window.visualViewport;
    const top=viewport?.offsetTop ?? 0,left=viewport?.offsetLeft ?? 0;
    const bottom=top+(viewport?.height ?? window.innerHeight);
    const right=left+(viewport?.width ?? window.innerWidth);
    const width=Math.min(Math.max(rect.width,240),right-left-16);
    const below=bottom-rect.bottom-8,above=rect.top-top-8;
    const upward=below<140 && above>below;
    const height=Math.max(0,Math.min(264,upward?above:below));
    Object.assign(popup.style,{
      width:`${width}px`,left:`${Math.max(left+8,Math.min(rect.left,right-width-8))}px`,
      maxHeight:`${height}px`,top:`${upward?rect.top-Math.min(popup.scrollHeight,height)-4:rect.bottom+4}px`,
    });
  }
  function highlight(index) {
    selected=index;
    [...popup.querySelectorAll('[role=option]')].forEach((node,i)=>node.setAttribute('aria-selected',String(i===selected)));
    if(selected<0){active?.removeAttribute('aria-activedescendant');return;}
    const node=popup.children[selected];
    active.setAttribute('aria-activedescendant',node.id);
    node.scrollIntoView({block:'nearest'});
  }
  function choose(index) {
    const field=active,value=choices[index]?.value;
    if(!field || value==null)return;
    close();field.value=value;
    field.dispatchEvent(new Event('input',{bubbles:true}));
    field.dispatchEvent(new Event('change',{bubbles:true}));
    field.blur();
  }
  function render() {
    if(!active)return;
    const source=fields.get(active).source;
    const currentValue=active.value.trim().toUpperCase();
    choices=[...source.options].filter(option=>!option.disabled && (!query || `${option.value} ${option.label}`.toUpperCase().includes(query.toUpperCase())));
    let matchedIndex=-1;
    popup.replaceChildren(...choices.map((option,index)=>{
      const isSelected=Boolean(currentValue) && option.value.trim().toUpperCase()===currentValue;
      if(isSelected && matchedIndex<0)matchedIndex=index;
      const button=document.createElement('button');
      button.type='button';button.tabIndex=-1;button.id=`${prefix}-option-${index}`;
      button.setAttribute('role','option');button.setAttribute('aria-selected',String(isSelected));
      button.textContent=option.label===option.value?option.value:`${option.value} · ${option.label}`;
      button.addEventListener('click',()=>choose(index));
      return button;
    }));
    if(!choices.length){const empty=document.createElement('span');empty.textContent='No options';popup.append(empty);}
    popup.hidden=false;active.setAttribute('aria-expanded','true');
    selected=matchedIndex;
    if(selected>=0)active.setAttribute('aria-activedescendant',popup.children[selected].id);
    else active.removeAttribute('aria-activedescendant');
    popup.scrollTop=0;position();
    if(selected>=0)popup.children[selected]?.scrollIntoView({block:'nearest'});
  }
  function open(field) {
    if(field.disabled)return;
    if(active!==field)close();
    active=field;query='';
    popup.setAttribute('aria-label',field.labels?.[0]?.textContent ?? field.name);
    render();
  }
  for(const field of form.querySelectorAll('input[list]')) {
    const source=document.getElementById(field.getAttribute('list'));
    field.removeAttribute('list');
    field.setAttribute('role','combobox');field.setAttribute('aria-autocomplete','list');
    field.setAttribute('aria-haspopup','listbox');field.setAttribute('aria-controls',popup.id);
    field.setAttribute('aria-expanded','false');field.setAttribute('autocapitalize','characters');
    const wrapper=document.createElement('div');wrapper.className='dep-option-field';
    field.replaceWith(wrapper);wrapper.append(field);
    const toggle=document.createElement('button');toggle.type='button';toggle.className='dep-option-toggle';
    toggle.textContent='▾';toggle.setAttribute('aria-label',`${field.labels?.[0]?.textContent ?? field.name} options`);
    toggle.setAttribute('aria-controls',popup.id);toggle.disabled=field.disabled;
    wrapper.append(toggle);fields.set(field,{source,toggle});
    toggle.addEventListener('click',()=>active===field?close():open(field));
    field.addEventListener('focus',()=>open(field));
    field.addEventListener('click',()=>open(field));
    field.addEventListener('input',()=>{if(active===field){query=field.value;render();}});
    field.addEventListener('keydown',event=>{
      if(event.key==='Escape' || event.key==='Tab'){close();return;}
      if(event.key==='ArrowDown' || event.key==='ArrowUp') {
        event.preventDefault();if(active!==field)open(field);
        if(choices.length)highlight((selected+(event.key==='ArrowDown'?1:selected<0?0:-1)+choices.length)%choices.length);
      } else if(event.key==='Enter' && active===field && selected>=0){event.preventDefault();choose(selected);}
    });
    new MutationObserver(()=>{toggle.disabled=field.disabled;if(field.disabled && active===field)close();}).observe(field,{attributes:true,attributeFilter:['disabled']});
    new MutationObserver(()=>{if(active===field)render();}).observe(source,{childList:true,subtree:true});
  }
  document.addEventListener('pointerdown',event=>{
    if(active && !popup.contains(event.target) && !fields.get(active).toggle.contains(event.target) && event.target!==active)close();
  });
  document.addEventListener('focusin',event=>{
    if(active && event.target!==active && !popup.contains(event.target) && event.target!==fields.get(active).toggle)close();
  });
  window.addEventListener('resize',position);
  window.addEventListener('scroll',event=>{if(!popup.contains(event.target))position();},true);
  window.visualViewport?.addEventListener('resize',position);
  window.visualViewport?.addEventListener('scroll',position);
}
