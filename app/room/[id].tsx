import React,{useEffect,useState} from 'react';
import {View,Text,TouchableOpacity,StyleSheet,StatusBar,ActivityIndicator} from 'react-native';
import {router,useLocalSearchParams} from 'expo-router';
import * as SecureStore from 'expo-secure-store';
import {AudioSession,LiveKitRoom,registerGlobals} from '@livekit/react-native';

registerGlobals();
const API='https://voice-king-api.onrender.com',gold='#F5C451',muted='#A9A1B8';
type VoiceConfig={serverUrl:string;token:string;roomName:string};
type Seat={seatNo:number;occupied:boolean;user_id?:string;display_name?:string;mic_muted?:boolean};
export default function RoomDetail(){
 const {id}=useLocalSearchParams<{id:string}>();
 const [busy,setBusy]=useState(true),[joined,setJoined]=useState(false),[voice,setVoice]=useState<VoiceConfig|null>(null),[message,setMessage]=useState(''),[connected,setConnected]=useState(false),[micOn,setMicOn]=useState(true),[seats,setSeats]=useState<Seat[]>([]),[ownSeat,setOwnSeat]=useState<number|null>(null),[seatBusy,setSeatBusy]=useState(false);
 useEffect(()=>{let active=true;(async()=>{
  try{
   const token=await SecureStore.getItemAsync('vk_session_token');
   if(!token){router.replace('/auth' as any);return;}
   const headers={Authorization:'Bearer '+token,'Content-Type':'application/json'};
   const joinedRes=await fetch(API+'/api/rooms/'+encodeURIComponent(String(id))+'/join',{method:'POST',headers});
   const joinedData=await joinedRes.json().catch(()=>({}));
   if(!joinedRes.ok)throw new Error(joinedData.error||'Room join nahi hua');
   if(active)setJoined(true);
   const seatRes=await fetch(API+'/api/rooms/'+encodeURIComponent(String(id))+'/seats',{headers:{Authorization:'Bearer '+token}});
   const seatData=await seatRes.json().catch(()=>({}));
   if(seatRes.ok&&active){setSeats(Array.isArray(seatData.seats)?seatData.seats:[]);setOwnSeat(seatData.ownSeat??null);}
   const voiceRes=await fetch(API+'/api/rooms/'+encodeURIComponent(String(id))+'/voice-token',{method:'POST',headers});
   const voiceData=await voiceRes.json().catch(()=>({}));
   if(!voiceRes.ok)throw new Error(voiceData.error||'Voice service abhi ready nahi hai');
   if(active){setVoice({serverUrl:voiceData.serverUrl,token:voiceData.token,roomName:voiceData.roomName});setMessage('Connecting to live voice...');}
  }catch(e:any){if(active)setMessage(e.message||'Room join nahi hua');}
  finally{if(active)setBusy(false);}
 })();return()=>{active=false;};},[id]);
 useEffect(()=>{if(!voice)return;let active=true;(async()=>{try{await AudioSession.startAudioSession();}catch(e:any){if(active)setMessage(e?.message||'Audio session start nahi hua');}})();return()=>{active=false;AudioSession.stopAudioSession();};},[voice]);
 const refreshSeats=async()=>{const t=await SecureStore.getItemAsync('vk_session_token');if(!t)return;const r=await fetch(API+'/api/rooms/'+encodeURIComponent(String(id))+'/seats',{headers:{Authorization:'Bearer '+t}});const j=await r.json().catch(()=>({}));if(r.ok){setSeats(Array.isArray(j.seats)?j.seats:[]);setOwnSeat(j.ownSeat??null);}};
 const seatAction=async(seat:Seat)=>{if(seatBusy)return;setSeatBusy(true);try{const t=await SecureStore.getItemAsync('vk_session_token');if(!t)throw new Error('Sign in required');const own=ownSeat===seat.seatNo;const r=await fetch(API+'/api/rooms/'+encodeURIComponent(String(id))+'/seats/'+seat.seatNo+(own?'':'/take'),{method:own?'DELETE':'POST',headers:{Authorization:'Bearer '+t}});const j=await r.json().catch(()=>({}));if(!r.ok)throw new Error(j.error||'Seat update failed');await refreshSeats();setMessage(own?'Seat released.':('You are on seat '+seat.seatNo+'.'));}catch(e:any){setMessage(e.message||'Seat update failed');await refreshSeats();}finally{setSeatBusy(false);}};
 const leave=()=>{setVoice(null);router.replace('/rooms' as any);};
 return <View style={s.root}><StatusBar barStyle="light-content"/><TouchableOpacity onPress={leave}><Text style={s.back}>‹  All rooms</Text></TouchableOpacity>
  <View style={s.card}><Text style={s.mic}>🎙️</Text><Text style={s.title}>VOICE <Text style={{color:gold}}>KING</Text></Text><Text style={s.subtitle}>LIVE ROOM</Text>
   {busy?<ActivityIndicator color={gold} size="large" style={{marginTop:25}}/>:<>
    <Text style={[s.status,{color:connected?'#9ee6b1':joined?gold:'#ff9292'}]}>{connected?'● LIVE VOICE CONNECTED':joined?'ROOM JOINED':'CONNECTION ISSUE'}</Text>
    <Text style={s.message}>{message}</Text>
    <View style={s.seatPanel}><Text style={s.seatTitle}>🎙️  VOICE SEATS · {seats.length||12}/12</Text><Text style={s.seatHint}>Tap an empty seat to sit. Tap your seat to leave it.</Text><View style={s.seatGrid}>{(seats.length?seats:Array.from({length:12},(_,i)=>({seatNo:i+1,occupied:false}))).map(seat=><TouchableOpacity key={seat.seatNo} disabled={seatBusy||(seat.occupied&&ownSeat!==seat.seatNo)} onPress={()=>seatAction(seat)} style={[s.seat,{borderColor:ownSeat===seat.seatNo?gold:seat.occupied?'#59496c':'#49375f',backgroundColor:ownSeat===seat.seatNo?'#57411b':seat.occupied?'#30243e':'#171222'}]}><Text style={s.seatNo}>{seat.seatNo}</Text><Text numberOfLines={1} style={s.seatName}>{ownSeat===seat.seatNo?'YOU':seat.occupied?(seat.display_name||'Taken'):'＋ Empty'}</Text></TouchableOpacity>)}</View></View>
    {voice?<LiveKitRoom serverUrl={voice.serverUrl} token={voice.token} connect={true} audio={micOn} video={false} options={{adaptiveStream:true,dynacast:true}} onConnected={()=>{setConnected(true);setMessage('You are connected. Speak now!');}} onDisconnected={()=>setConnected(false)} onError={(e:any)=>{setConnected(false);setMessage(e?.message||'Voice connection failed');}}>
      <View style={s.audio}><Text style={s.audioTitle}>🎧  Live voice is on</Text><Text style={s.audioText}>You can now talk with members in this room. Keep the app open while speaking.</Text>
       <TouchableOpacity style={[s.button,{backgroundColor:micOn?gold:'#4a355f'}]} onPress={()=>setMicOn(v=>!v)}><Text style={[s.buttonText,{color:micOn?'#24172f':'#fff'}]}>{micOn?'🎙️  Mute microphone':'🔇  Unmute microphone'}</Text></TouchableOpacity>
      </View>
    </LiveKitRoom>:<View style={s.audio}><Text style={s.audioTitle}>Live voice setup pending</Text><Text style={s.audioText}>{message||'Voice service credentials are not connected yet.'}</Text></View>}
    <TouchableOpacity style={s.leave} onPress={leave}><Text style={s.leaveText}>Leave room</Text></TouchableOpacity>
   </>}
  </View></View>;
}
const s=StyleSheet.create({root:{flex:1,backgroundColor:'#100d1c',padding:20,paddingTop:58},back:{color:'#d9c6ff',fontWeight:'800',fontSize:15},card:{flex:1,justifyContent:'center',alignItems:'center',padding:20},mic:{fontSize:56},title:{color:'#fff',fontSize:27,fontWeight:'900',letterSpacing:2,marginTop:18},subtitle:{color:gold,fontSize:10,letterSpacing:3,marginTop:5},status:{fontWeight:'900',fontSize:16,marginTop:28},message:{color:gold,textAlign:'center',marginTop:10,lineHeight:20},audio:{backgroundColor:'#211637',borderWidth:1,borderColor:'#4b3569',borderRadius:18,padding:18,marginTop:28,width:'100%'},audioTitle:{color:'#fff',fontWeight:'900',fontSize:16},audioText:{color:muted,fontSize:12,lineHeight:18,marginTop:8},button:{padding:15,borderRadius:12,marginTop:20,alignItems:'center'},buttonText:{fontWeight:'900'},leave:{backgroundColor:'#34244d',padding:15,borderRadius:12,marginTop:18,width:'100%',alignItems:'center'},leaveText:{color:'#fff',fontWeight:'900'},seatPanel:{width:'100%',backgroundColor:'#211637',borderWidth:1,borderColor:'#4b3569',borderRadius:18,padding:14,marginTop:22},seatTitle:{color:'#fff',fontWeight:'900',fontSize:14},seatHint:{color:muted,fontSize:10,marginTop:5,marginBottom:12},seatGrid:{flexDirection:'row',flexWrap:'wrap',justifyContent:'space-between',gap:8},seat:{width:'31%',minHeight:58,borderWidth:1,borderRadius:12,alignItems:'center',justifyContent:'center',padding:6},seatNo:{color:gold,fontWeight:'900',fontSize:16},seatName:{color:'#fff',fontSize:9,marginTop:3}});
