import React,{useCallback,useEffect,useState} from 'react';
import {View,Text,TouchableOpacity,TextInput,ScrollView,StyleSheet,ActivityIndicator} from 'react-native';
import * as SecureStore from 'expo-secure-store';

const API='https://voice-king-api.onrender.com';
const gold='#E9C36A',bg='#171020',muted='#B9AEC3';
type Room={id:string;game_key?:string;status?:string;max_players?:number;player_count?:number;players?:any[]};
const moves:Record<string,{label:string;move:string}[]>={
 luckyfruit:[['Cherry','cherry'],['Grapes','grapes'],['Lemon','lemon'],['Watermelon','watermelon'],['Orange','orange'],['Apple','apple']].map(([label,move])=>({label,move})),
 giftwheel:[{label:'SPIN ROYAL WHEEL',move:'spin'}],
 royalquiz:['A','B','C','D'].map((label,i)=>({label,move:String(i)})),
 'lucky77-pro':Array.from({length:7},(_,i)=>({label:String(i+1),move:String(i+1)})),
 greedybaby:['red','blue','gold','green'].map(x=>({label:x.toUpperCase()+' STAR',move:x})),
 greedystar:[1,2,3].map(x=>({label:'STAR '+x,move:String(x)})),
 'lucky-crash':[{label:'CASH OUT',move:'cashout'},{label:'HOLD',move:'hold'}],
 lucky777:Array.from({length:7},(_,i)=>({label:'7️⃣ '+(i+1),move:String(i+1)})),
 crashrocket:[1,2,3,4,5].map(x=>({label:'LAUNCH '+x,move:String(x)})),
 'super-gems':[1,2,3,4].map(x=>({label:'GEM '+x,move:String(x)})),
 'original-777':[{label:'SPIN REELS',move:'spin'}],
 megajackpot:[1,2,3].map(x=>({label:'CHEST '+x,move:String(x)})),
 dragonvstiger:[{label:'🐉 DRAGON',move:'dragon'},{label:'🐅 TIGER',move:'tiger'}],
 'lucky-bag':[1,2,3,4].map(x=>({label:'BAG '+x,move:String(x)})),
 'video-music':['A','B','C','D'].map((label,i)=>({label:'OPTION '+label,move:String(i)})),
 pk:['rock','paper','scissors'].map(x=>({label:x.toUpperCase(),move:x})),
 'super-winner':Array.from({length:10},(_,i)=>({label:String(i+1),move:String(i+1)}))
};
const instructions:Record<string,string>={luckyfruit:'Pick a fruit. Server reveals the round fruit.',giftwheel:'Spin for a server-selected royal prize.',royalquiz:'Pick A–D. Server checks the answer.', 'lucky77-pro':'Guess the lucky number from 1–7.',greedybaby:'Choose a star colour.',greedystar:'Collect one of three stars.', 'lucky-crash':'Cash out safely or risk the round.',lucky777:'Guess the winning digit.',crashrocket:'Choose your launch level.', 'super-gems':'Find the hidden gem.', 'original-777':'Spin the 777 reels.',megajackpot:'Choose a mystery chest.',dragonvstiger:'Choose Dragon or Tiger.', 'lucky-bag':'Choose a lucky bag.', 'video-music':'Answer the music prompt.',pk:'Play rock-paper-scissors against the server.', 'super-winner':'Pick the winning target from 1–10.'};
export default function MultiplayerLobby({gameKey,title}:{gameKey:string;title:string}){
 const [rooms,setRooms]=useState<Room[]>([]),[room,setRoom]=useState<any>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[maxPlayers,setMaxPlayers]=useState('4'),[lastOutcome,setLastOutcome]=useState('');
 const request=async(path:string,method='GET',body?:any)=>{
  const token=await SecureStore.getItemAsync('vk_session_token');
  if(!token) throw new Error('Pehle account me sign in karo.');
  const response=await fetch(API+path,{method,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
  const data=await response.json().catch(()=>({}));
  if(!response.ok) throw new Error(data.error||'Multiplayer request failed');
  return data;
 };
 const refresh=useCallback(async()=>{try{const d=await request('/api/multiplayer/rooms?game='+encodeURIComponent(gameKey));setRooms(d.rooms||[]);}catch(e:any){setError(e.message||'Rooms load nahi hue');}},[gameKey]);
 const refreshState=useCallback(async(id:string)=>{try{const d=await request('/api/multiplayer/rooms/'+id+'/state');setRoom(d);}catch(e:any){setError(e.message||'Room state load nahi hua');}},[]);
 useEffect(()=>{refresh();const t=setInterval(refresh,5000);return()=>clearInterval(t);},[refresh]);
 useEffect(()=>{if(!room?.room?.id&&!room?.id)return;const id=room.room?.id||room.id;const t=setInterval(()=>refreshState(id),2000);return()=>clearInterval(t);},[room?.room?.id,room?.id,refreshState]);
 const run=async(fn:()=>Promise<any>)=>{setBusy(true);setError('');try{await fn();}catch(e:any){setError(e.message||'Something went wrong');}finally{setBusy(false);}};
 const create=()=>run(async()=>{const d=await request('/api/multiplayer/rooms','POST',{game:gameKey,maxPlayers:Number(maxPlayers)});setRoom(d);await refresh();});
 const join=(id:string)=>run(async()=>{await request('/api/multiplayer/rooms/'+id+'/join','POST',{});await refreshState(id);await refresh();});
 const ready=()=>run(async()=>{const id=room?.room?.id||room?.id;if(!id)return;await request('/api/multiplayer/rooms/'+id+'/ready','POST',{ready:true});await refreshState(id);});
 const action=(move:string)=>run(async()=>{const id=room?.room?.id||room?.id;if(!id)return;const d=await request('/api/multiplayer/rooms/'+id+'/action','POST',{move});setLastOutcome((d.outcome||'Round complete')+' · +'+d.points+' points');await refreshState(id);});
 const current=room?.room||room,players=room?.players||current?.players||[],options=moves[gameKey]||[];
 return <View style={s.card}>
  <Text style={s.heading}>♛ LIVE MULTIPLAYER · {title}</Text>
  <Text style={s.note}>Real online room · server-verified rounds · practice points only · no coin wagers</Text>
  {current?.id?<View style={s.room}>
   <Text style={s.roomTitle}>ROOM CONNECTED</Text>
   <Text style={s.meta}>Room: {String(current.id).slice(0,8)} · {players.length}/{current.maxPlayers||4} players</Text>
   {players.map((p:any,i:number)=><Text key={p.user_id||i} style={s.player}>♟ {p.display_name||p.name||'Player'} · {p.score||0} pts {p.ready?'· READY':''}</Text>)}
   {current.status==='active'?<><Text style={s.meta}>{instructions[gameKey]||'Play the round.'} First to 20 points wins.</Text><View style={s.moves}>{options.map(o=><TouchableOpacity key={o.move} disabled={busy} onPress={()=>action(o.move)} style={s.move}><Text style={s.buttonText}>{o.label}</Text></TouchableOpacity>)}</View>{!!lastOutcome&&<Text style={s.outcome}>{lastOutcome}</Text>}</>:current.status==='finished'?<Text style={s.roomTitle}>MATCH FINISHED · WINNER REACHED 20 POINTS</Text>:<TouchableOpacity disabled={busy} onPress={ready} style={s.button}><Text style={s.buttonText}>I'M READY</Text></TouchableOpacity>}
  </View>:<>
   <View style={s.row}><Text style={s.meta}>Players per room</Text><TextInput value={maxPlayers} onChangeText={setMaxPlayers} keyboardType="number-pad" style={s.input}/></View>
   <TouchableOpacity disabled={busy} onPress={create} style={s.button}><Text style={s.buttonText}>CREATE ONLINE ROOM</Text></TouchableOpacity>
   <Text style={s.subhead}>OPEN ROOMS</Text>
   <ScrollView style={{maxHeight:190}} nestedScrollEnabled>{rooms.length?rooms.map((r,i)=><View key={r.id||i} style={s.roomRow}><View style={{flex:1}}><Text style={s.player}>ROOM {String(r.id||'').slice(0,8)}</Text><Text style={s.meta}>{r.player_count||0}/{r.max_players||4} players · {r.status||'waiting'}</Text></View><TouchableOpacity disabled={busy} onPress={()=>join(r.id)} style={s.join}><Text style={s.buttonText}>JOIN</Text></TouchableOpacity></View>):<Text style={s.meta}>No waiting room. Create one to start.</Text>}</ScrollView>
  </>}
  {!!error&&<Text style={s.error}>{error}</Text>}
  {busy&&<ActivityIndicator color={gold} style={{marginTop:8}}/>}
  <TouchableOpacity onPress={()=>run(refresh)} style={s.refresh}><Text style={s.meta}>↻ REFRESH ROOMS</Text></TouchableOpacity>
 </View>;
}
const s=StyleSheet.create({card:{backgroundColor:bg,borderColor:'#80633A',borderWidth:1,borderRadius:16,padding:14,marginBottom:14},heading:{color:gold,fontSize:12,fontWeight:'900',letterSpacing:1},note:{color:muted,fontSize:9,marginTop:5,marginBottom:12},row:{flexDirection:'row',alignItems:'center',justifyContent:'space-between'},input:{color:'#FFF',backgroundColor:'#2A2031',borderColor:'#594563',borderWidth:1,borderRadius:8,padding:7,minWidth:55,textAlign:'center'},button:{backgroundColor:gold,borderRadius:9,padding:12,alignItems:'center',marginTop:10},buttonText:{color:'#21172A',fontSize:10,fontWeight:'900'},subhead:{color:'#F5EBDD',fontSize:10,fontWeight:'900',marginTop:16,marginBottom:8},meta:{color:muted,fontSize:9},room:{backgroundColor:'#24192E',padding:12,borderRadius:10},roomTitle:{color:gold,fontSize:11,fontWeight:'900'},player:{color:'#FFF',fontSize:10,fontWeight:'800',marginTop:7},roomRow:{flexDirection:'row',alignItems:'center',paddingVertical:9,borderBottomWidth:1,borderBottomColor:'#44334F'},join:{backgroundColor:gold,paddingHorizontal:14,paddingVertical:9,borderRadius:8},moves:{flexDirection:'row',flexWrap:'wrap',gap:7,marginTop:10},move:{backgroundColor:gold,borderRadius:8,paddingHorizontal:10,paddingVertical:11,minWidth:'30%',alignItems:'center'},outcome:{color:gold,fontSize:10,fontWeight:'800',marginTop:12},error:{color:'#FF9A9A',fontSize:10,marginTop:9},refresh:{alignItems:'center',paddingTop:12}});
