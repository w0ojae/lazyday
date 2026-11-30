const drinkNames={coffee:'커피',tea:'차',cocoa:'코코아'};
const serviceMessages={
  queued:'직원이 주문을 받을 준비를 하고 있어요',
  preparing:'음료를 준비하고 있어요',
  waiting:'직원이 통로가 비기를 기다려요',
  delivering:'직원이 음료를 가져오고 있어요',
  placing:'음료를 내려놓고 있어요',
  returning:'직원이 자리로 돌아가고 있어요',
  cancelled:'자리에 돌아오면 다시 주문할 수 있어요',
};
const active=status=>status!=='idle';
const clock=seconds=>String(Math.floor(seconds/60)).padStart(2,'0')+':'+String(seconds%60).padStart(2,'0');

export function createCafeRestUI({session,seats,placement,getNpcs,getDrinks,getView,takeSeat,onStart,onSip,toast,canvas,document:doc=globalThis.document}={}){
  const $=id=>doc.getElementById(id),abort=new AbortController();
  let drink='coffee',serial=0,order=null,servedSession=0,lastViewSeated=false,lastSeat=null,disposed=false,retryAt=0;
  const listen=(node,event,handler)=>node.addEventListener(event,handler,{signal:abort.signal});
  const text=(node,value)=>{if(node.textContent!==value)node.textContent=value;};
  const hide=(node,value)=>{if(node.hidden!==value)node.hidden=value;};
  const data=(node,key,value)=>{if(node.dataset[key]!==value)node.dataset[key]=value;};
  const panel=$('rest-panel'),paused=$('rest-paused'),setup=$('rest-setup'),controls=$('rest-session-controls');
  const seatName=$('rest-seat-name'),restClock=$('rest-clock'),compactClock=$('rest-compact-clock');
  const clockCaption=$('rest-clock-caption'),pauseButton=$('rest-pause'),moreButton=$('rest-more'),orderStatus=$('rest-order-status');
  const drinkButtons=doc.querySelectorAll('[data-drink]');
  const seatsById=new Map(seats.map(seat=>[seat.id,seat]));
  const painted={};
  const seatStatus=$('seat-status-panel'),seatStatusToggle=$('seat-status-toggle'),seatStatusCount=$('seat-status-count');
  const seatRows=seats.map(seat=>{
    const row=doc.createElement('li'),label=doc.createElement('span'),status=doc.createElement('span');
    row.dataset.seatId=seat.id;
    label.textContent=seat.label.replace(seat.floor+'층 ','');
    status.className='seat-availability';
    status.textContent='확인 중';
    row.appendChild(label);row.appendChild(status);
    $('seat-status-list-'+seat.floor).appendChild(row);
    return {id:seat.id,row,status,available:null};
  });
  let displayedFreeCount=null,seatStatusNpcs,seatStatusRevision;

  function setSeatStatusOpen(open){
    seatStatus.hidden=!open;
    seatStatusToggle.setAttribute('aria-expanded',String(open));
  }
  function updateSeatStatus(){
    const npcs=getNpcs();
    if(!npcs)return;
    const revision=npcs.seatAvailabilityRevision;
    if(revision!==undefined&&npcs===seatStatusNpcs&&revision===seatStatusRevision)return;
    seatStatusNpcs=npcs;
    seatStatusRevision=revision;
    let freeCount=0;
    for(const entry of seatRows){
      const available=npcs.isSeatAvailable(entry.id);
      if(available)freeCount++;
      if(entry.available===available)continue;
      entry.available=available;
      entry.row.dataset.available=String(available);
      entry.status.textContent=available?'빈자리':'이용 중';
    }
    if(displayedFreeCount===freeCount)return;
    displayedFreeCount=freeCount;
    seatStatusCount.textContent='빈자리 '+freeCount+' / '+seatRows.length;
  }
  const ownSeat=()=>active(session.state.status)?session.state.seatId:null;
  const seatedHere=()=>{const view=getView();return view.seated&&view.seatId===session.state.seatId;};
  function cancelOrder(){const pending=order;order=null;retryAt=0;if(pending)getNpcs()?.cancelDrink(pending.id);}
  function end({release=true}={}){
    cancelOrder();session.finish();servedSession=0;getDrinks()?.clear();
    if(release&&!getView().seated)getNpcs()?.releasePlayerSeat();
    update();
  }
  function requestOrder(){
    const state=session.state;
    if(!active(state.status)||!seatedHere()||servedSession===state.id||order)return;
    order={id:++serial,sessionId:state.id,seatId:state.seatId,drink:state.drink,state:'queued'};retryAt=0;
  }
  function start(){
    const view=getView();if(!view.seated||view.busy||!seatsById.has(view.seatId))return;
    if(active(session.state.status)&&session.state.seatId===view.seatId)return;
    if(active(session.state.status))end({release:false});
    const minutes=Number($('rest-duration').value)||null;
    if(session.start({seatId:view.seatId,minutes,drink})){
      getDrinks()?.showSeat(view.seatId);requestOrder();onStart?.();
      toast('편하게 쉬세요. 음료를 준비할게요.');update();
    }
  }
  function pauseForLeave(){
    if(session.state.status==='running')session.pause();
    cancelOrder();
  }
  function onServiceState(event){
    if(!order||event.id!==order.id||order.sessionId!==session.state.id)return;
    order.state=event.state;update();
  }
  function onServe(event){
    if(!order||event.id!==order.id||order.sessionId!==session.state.id||event.seatId!==order.seatId||event.seatId!==session.state.seatId||event.drink!==order.drink||!seatedHere())return;
    const position=placement.seats[event.seatId];if(!position)return;
    if(getDrinks()?.serve({...event,position:position.cup,yaw:position.yaw??0})){
      servedSession=session.state.id;order.state='served';toast(drinkNames[event.drink]+'가 도착했어요. 컵을 눌러 마셔보세요.');
    }
    update();
  }
  function update(){
    if(disposed)return;
    const state=session.update(),view=getView();
    if(lastViewSeated&&(!view.seated||lastSeat!==view.seatId))pauseForLeave();
    lastViewSeated=!!view.seated;lastSeat=view.seatId;
    if(view.seated&&active(session.state.status)&&view.seatId!==session.state.seatId){end({release:false});return;}
    if(order&&order.sessionId===state.id&&view.seated&&view.seatId===state.seatId&&order.state==='queued'&&Date.now()>=retryAt){
      retryAt=Date.now()+800;
      const pending=order;pending.state='preparing';
      if(!getNpcs()?.requestDrink({id:pending.id,seatId:pending.seatId,drink:pending.drink})&&order===pending)pending.state='queued';
    }
    if(!view.active&&!view.introBlocked)updateSeatStatus();
    else if(!seatStatus.hidden)setSeatStatusOpen(false);

    const current=session.state,hasSession=active(current.status);
    const isHere=!!view.seated&&view.seatId===current.seatId;
    const panelVisible=!!view.seated&&!view.introBlocked;
    const orderState=order?.state??'none';
    const seconds=Math.max(0,Math.ceil((current.remainingMs??current.elapsedMs??0)/1000));
    const drinkReady=servedSession===current.id&&hasSession;
    const drinkStats=drinkReady?getDrinks()?.stats:null;
    const sips=drinkReady&&!drinkStats?.placing?drinkStats?.sipsRemaining??0:null;
    if(painted.status===current.status&&painted.sessionSeat===current.seatId&&painted.seat===view.seatId&&
        painted.panelVisible===panelVisible&&painted.introBlocked===view.introBlocked&&painted.isHere===isHere&&
        painted.seconds===seconds&&painted.minutes===current.minutes&&painted.drink===current.drink&&
        painted.orderState===orderState&&painted.sips===sips)return;
    Object.assign(painted,{status:current.status,sessionSeat:current.seatId,seat:view.seatId,
      panelVisible,introBlocked:view.introBlocked,isHere,seconds,minutes:current.minutes,drink:current.drink,orderState,sips});

    hide(panel,!panelVisible);
    hide(paused,!!view.introBlocked||!hasSession||isHere);
    hide(setup,hasSession&&isHere);
    hide(controls,!hasSession||!isHere);
    doc.body.classList.toggle('rest-mode',panelVisible);
    text(seatName,seatsById.get(view.seatId)?.label??'창가 휴식');
    const timer=clock(seconds), completed=current.status==='completed';
    text(restClock,timer);
    hide(compactClock,!panelVisible||!hasSession||!isHere);
    if(!compactClock.hidden)text(compactClock,completed?'완료':timer);
    text(clockCaption,completed?'잘 쉬었어요':current.status==='paused'?'잠시 멈춘 휴식':current.minutes===null?'시간에 쫓기지 않고 쉬는 중':'나를 위한 휴식');
    text(pauseButton,current.status==='paused'?'계속 쉬기':'잠시 멈춤');
    hide(pauseButton,completed);
    hide(moreButton,!completed);
    const serviceMessage=orderState==='none'?'':orderState==='served'?drinkNames[current.drink]+'와 함께 쉬어가세요':
      serviceMessages[orderState]??serviceMessages.delivering;
    const statusMessage=sips===null?serviceMessage:sips?'컵을 눌러 마실 수 있어요. '+sips+'모금 남았어요.':'다 마셨어요.';
    text(orderStatus,statusMessage);
    data(panel,'state',current.status);
    data(panel,'order',orderState);
    data(panel,'seat',view.seatId??'');
    if(canvas){data(canvas,'restStatus',current.status);data(canvas,'restSeat',current.seatId??'');data(canvas,'restOrder',orderState);}
  }
  function canSip(){
    const view=getView(), current=session.state, drinkStats=getDrinks()?.stats;
    return !disposed&&!view.busy&&!view.introBlocked&&view.seated&&view.seatId===current.seatId&&
      active(current.status)&&servedSession===current.id&&!!drinkStats?.visible&&!drinkStats.placing&&drinkStats.sipsRemaining>0;
  }
  function sip(){
    if(!canSip()||!getDrinks()?.sip())return false;
    update();
    onSip?.();
    return true;
  }
  listen(seatStatusToggle,'click',()=>{
    const view=getView();
    if(view.active||view.busy||view.introBlocked)return;
    updateSeatStatus();
    setSeatStatusOpen(seatStatus.hidden);
  });
  listen($('rest-start'),'click',start);
  for(const button of drinkButtons)listen(button,'click',()=>{
    drink=button.dataset.drink;
    for(const option of drinkButtons)option.setAttribute('aria-pressed',String(option===button));
  });
  listen(pauseButton,'click',()=>{if(session.state.status==='paused'){session.resume();requestOrder();}else session.pause();update();});
  listen(moreButton,'click',()=>{session.extend(5);requestOrder();update();});
  listen($('rest-finish'),'click',()=>end());listen($('rest-paused-finish'),'click',()=>end());
  listen($('rest-return-seat'),'click',()=>{
    const seat=seatsById.get(ownSeat());
    if(seat&&takeSeat(seat))update();
  });
  return {update,onServiceState,onServe,pauseForLeave,end,canSip,sip,
    get holdsSeatClaim(){return active(session.state.status);},get reservedSeatId(){return ownSeat();},
    get visibleDrink(){
      if(!active(session.state.status))return false;
      const view=getView();
      return !!view.seated&&view.seatId===session.state.seatId&&!view.introBlocked;
    },
    dispose(){if(disposed)return;abort.abort();cancelOrder();disposed=true;}};
}
