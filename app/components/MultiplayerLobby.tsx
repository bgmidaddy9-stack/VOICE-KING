import React,{useCallback,useEffect,useState} from 'react';
import {View,Text,TouchableOpacity,TextInput,ScrollView,StyleSheet,ActivityIndicator} from 'react-native';
import * as SecureStore from 'expo-secure-store';

const API='https://voice-king-api.onrender.com';
const gold='#E9C36A',bg='#171020',muted='#B9AEC3';
type Room={id:string;game_key?:string;status?:string;max_players?:number;player_count?:number;players?:any[]};
export default function MultiplayerLobby({gameKey,title}:{gameKey:string;title:string}){
 const [rooms,setRooms]=useState<Room[]>([]),[room,setRoom]=useState<any>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[maxPlayers,setMaxPlayers]=useState('4');
 const request=async(path:string,method='GET',body?:any)=>{
  const token=await SecureStore.getItemAsync('vk_session_token');
  if(!token) throw new Error('Pehle account me sign in karo.');
  const response=await fetch(API+path,{method,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
  const data=await response.json().catch(()=>({}));
  if(!response.ok) throw new Error(data.error||'Multiplayer request failed');
  return data;
 };
 const refresh=useCallback(async()=>{
  try{const d=await request('/api/multiplayer/rooms?game='+encodeURIComponent(gameKey));setRooms(d.rooms||[]);}
  catch(e:any){setError(e.message||'Rooms load nahi hue');}
 },[gameKey]);
 const refreshState=useCallback(async(id:string)=>{
  try{const d=await request('/api/multiplayer/rooms/'+id+'/state');setRoom(d);}
  catch(e:any){setError(e.message||'Room state load nahi hua');}
 },[]);
 useEffect(()=>{refresh();const t=setInterval(refresh,5000);return()=>clearInterval(t);},[refresh]);
 useEffect(()=>{if(!room?.room?.id&&!room?.id)return;const id=room.room?.id||room.id;const t=setInterval(()=>refreshState(id),2500);return()=>clearInterval(t);},[room?.room?.id,room?.id,refreshState]);
 const run=async(fn:()=>Promise<any>)=>{setBusy(true);setError('');try{await fn();}catch(e:any){setError(e.message||'Something went wrong');}finally{setBusy(false);}};
 const create=()=>run(async()=>{const d=await request('/api/multiplayer/rooms','POST',{game:gameKey,maxPlayers:Number(maxPlayers)});setRoom(d);await refresh();});
 const join=(id:string)=>run(async()=>{const d=await request('/api/multiplayer/rooms/'+id+'/join','POST',{});setRoom(d);await refreshState(id);});
 const ready=()=>run(async()=>{const id=room?.room?.id||room?.id;if(!id)return;await request('/api/multiplayer/rooms/'+id+'/ready','POST',{ready:true});await refreshState(id);});
 const tap=()=>run(async()=>{const id=room?.room?.id||room?.id;if(!id)return;await request('/api/multiplayer/rooms/'+id+'/action','POST',{});await refreshState(id);});
 const current=room?.room||room;
 const players=room?.players||current?.players||[];
 const myPlayer=players.find((p:any)=>p.user_id===room?.me?.user_id);
 return <View style={s.card}>
  <Text style={s.heading}>♛ LIVE MULTIPLAYER · {title}</Text>
  <Text style={s.note}>Online room lobby · practice points only · no coin wagers</Text>
  {current?.id?<View style={s.room}>
   <Text style={s.roomTitle}>ROOM CONNECTED</Text>
   <Text style={s.meta}>Room: {String(current.id).slice(0,8)} · {players.length}/{current.max_players||4} players</Text>
   {players.map((p:any,i:number)=><Text key={p.user_id||i} style={s.player}>♟ {p.display_name||p.name||'Player'} · {p.score||0}/20 taps {p.ready?'· READY':''}</Text>)}
   {current.status==='active'?<><Text style={s.meta}>LIVE TAP RACE · First player to 20 taps wins.</Text><TouchableOpacity disabled={busy} onPress={tap} style={s.button}><Text style={s.buttonText}>TAP TO SCORE +1</Text></TouchableOpacity></>:current.status==='finished'?<Text style={s.roomTitle}>MATCH FINISHED</Text>:<TouchableOpacity disabled={busy} onPress={ready} style={s.button}><Text style={s.buttonText}>I'M READY</Text></TouchableOpacity>}
  </View>:<>
   <View style={s.row}><Text style={s.meta}>Players per room</Text><TextInput value={maxPlayers} onChangeText={setMaxPlayers} keyboardType="number-pad" style={s.input}/></View>
   <TouchableOpacity disabled={busy} onPress={create} style={s.button}><Text style={s.buttonText}>CREATE ONLINE ROOM</Text></TouchableOpacity>
   <Text style={s.subhead}>OPEN ROOMS</Text>
   <ScrollView style={{maxHeight:190}} nestedScrollEnabled>
    {rooms.length?rooms.map((r,i)=><View key={r.id||i} style={s.roomRow}><View style={{flex:1}}><Text style={s.player}>ROOM {String(r.id||'').slice(0,8)}</Text><Text style={s.meta}>{r.player_count||0}/{r.max_players||4} players · {r.status||'waiting'}</Text></View><TouchableOpacity disabled={busy} onPress={()=>join(r.id)} style={s.join}><Text style={s.buttonText}>JOIN</Text></TouchableOpacity></View>):<Text style={s.meta}>Abhi koi waiting room nahi hai. Naya room banao.</Text>}
   </ScrollView>
  </>}
  {!!error&&<Text style={s.error}>{error}</Text>}
  {busy&&<ActivityIndicator color={gold} style={{marginTop:8}}/>}
  <TouchableOpacity onPress={()=>run(refresh)} style={s.refresh}><Text style={s.meta}>↻ REFRESH ROOMS</Text></TouchableOpacity>
 </View>;
}
const s=StyleSheet.create({card:{backgroundColor:bg,borderColor:'#80633A',borderWidth:1,borderRadius:16,padding:14,marginBottom:14},heading:{color:gold,fontSize:12,fontWeight:'900',letterSpacing:1},note:{color:muted,fontSize:9,marginTop:5,marginBottom:12},row:{flexDirection:'row',alignItems:'center',justifyContent:'space-between'},input:{color:'#FFF',backgroundColor:'#2A2031',borderColor:'#594563',borderWidth:1,borderRadius:8,padding:7,minWidth:55,textAlign:'center'},button:{backgroundColor:gold,borderRadius:9,padding:12,alignItems:'center',marginTop:10},buttonText:{color:'#21172A',fontSize:10,fontWeight:'900'},subhead:{color:'#F5EBDD',fontSize:10,fontWeight:'900',marginTop:16,marginBottom:8},meta:{color:muted,fontSize:9},room:{backgroundColor:'#24192E',padding:12,borderRadius:10},roomTitle:{color:gold,fontSize:11,fontWeight:'900'},player:{color:'#FFF',fontSize:10,fontWeight:'800',marginTop:7},roomRow:{flexDirection:'row',alignItems:'center',paddingVertical:9,borderBottomWidth:1,borderBottomColor:'#44334F'},join:{backgroundColor:gold,paddingHorizontal:14,paddingVertical:9,borderRadius:8},error:{color:'#FF9A9A',fontSize:10,marginTop:9},refresh:{alignItems:'center',paddingTop:12}});
