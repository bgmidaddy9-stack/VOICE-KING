import React,{useEffect,useState} from 'react';
import {View,Text,TouchableOpacity,StyleSheet,StatusBar,ActivityIndicator} from 'react-native';
import {router,useLocalSearchParams} from 'expo-router';
import * as SecureStore from 'expo-secure-store';
import {AudioSession,LiveKitRoom,registerGlobals} from '@livekit/react-native';

registerGlobals();
const API='https://voice-king-api.onrender.com',gold='#F5C451',muted='#A9A1B8';
type VoiceConfig={serverUrl:string;token:string;roomName:string};
export default function RoomDetail(){
 const {id}=useLocalSearchParams<{id:string}>();
 const [busy,setBusy]=useState(true),[joined,setJoined]=useState(false),[voice,setVoice]=useState<VoiceConfig|null>(null),[message,setMessage]=useState(''),[connected,setConnected]=useState(false),[micOn,setMicOn]=useState(true);
 useEffect(()=>{let active=true;(async()=>{
  try{
   const token=await SecureStore.getItemAsync('vk_session_token');
   if(!token){router.replace('/auth' as any);return;}
   const headers={Authorization:'Bearer '+token,'Content-Type':'application/json'};
   const joinedRes=await fetch(API+'/api/rooms/'+encodeURIComponent(String(id))+'/join',{method:'POST',headers});
   const joinedData=await joinedRes.json().catch(()=>({}));
   if(!joinedRes.ok)throw new Error(joinedData.error||'Room join nahi hua');
   if(active)setJoined(true);
   const voiceRes=await fetch(API+'/api/rooms/'+encodeURIComponent(String(id))+'/voice-token',{method:'POST',headers});
   const voiceData=await voiceRes.json().catch(()=>({}));
   if(!voiceRes.ok)throw new Error(voiceData.error||'Voice service abhi ready nahi hai');
   if(active){setVoice({serverUrl:voiceData.serverUrl,token:voiceData.token,roomName:voiceData.roomName});setMessage('Connecting to live voice...');}
  }catch(e:any){if(active)setMessage(e.message||'Room join nahi hua');}
  finally{if(active)setBusy(false);}
 })();return()=>{active=false;};},[id]);
 useEffect(()=>{if(!voice)return;let active=true;(async()=>{try{await AudioSession.startAudioSession();}catch(e:any){if(active)setMessage(e?.message||'Audio session start nahi hua');}})();return()=>{active=false;AudioSession.stopAudioSession();};},[voice]);
 const leave=()=>{setVoice(null);router.replace('/rooms' as any);};
 return <View style={s.root}><StatusBar barStyle="light-content"/><TouchableOpacity onPress={leave}><Text style={s.back}>‹  All rooms</Text></TouchableOpacity>
  <View style={s.card}><Text style={s.mic}>🎙️</Text><Text style={s.title}>VOICE <Text style={{color:gold}}>KING</Text></Text><Text style={s.subtitle}>LIVE ROOM</Text>
   {busy?<ActivityIndicator color={gold} size="large" style={{marginTop:25}}/>:<>
    <Text style={[s.status,{color:connected?'#9ee6b1':joined?gold:'#ff9292'}]}>{connected?'● LIVE VOICE CONNECTED':joined?'ROOM JOINED':'CONNECTION ISSUE'}</Text>
    <Text style={s.message}>{message}</Text>
    {voice?<LiveKitRoom serverUrl={voice.serverUrl} token={voice.token} connect={true} audio={micOn} video={false} options={{adaptiveStream:true,dynacast:true}} onConnected={()=>{setConnected(true);setMessage('You are connected. Speak now!');}} onDisconnected={()=>setConnected(false)} onError={(e:any)=>{setConnected(false);setMessage(e?.message||'Voice connection failed');}}>
      <View style={s.audio}><Text style={s.audioTitle}>🎧  Live voice is on</Text><Text style={s.audioText}>You can now talk with members in this room. Keep the app open while speaking.</Text>
       <TouchableOpacity style={[s.button,{backgroundColor:micOn?gold:'#4a355f'}]} onPress={()=>setMicOn(v=>!v)}><Text style={[s.buttonText,{color:micOn?'#24172f':'#fff'}]}>{micOn?'🎙️  Mute microphone':'🔇  Unmute microphone'}</Text></TouchableOpacity>
      </View>
    </LiveKitRoom>:<View style={s.audio}><Text style={s.audioTitle}>Live voice setup pending</Text><Text style={s.audioText}>{message||'Voice service credentials are not connected yet.'}</Text></View>}
    <TouchableOpacity style={s.leave} onPress={leave}><Text style={s.leaveText}>Leave room</Text></TouchableOpacity>
   </>}
  </View></View>;
}
const s=StyleSheet.create({root:{flex:1,backgroundColor:'#100d1c',padding:20,paddingTop:58},back:{color:'#d9c6ff',fontWeight:'800',fontSize:15},card:{flex:1,justifyContent:'center',alignItems:'center',padding:20},mic:{fontSize:56},title:{color:'#fff',fontSize:27,fontWeight:'900',letterSpacing:2,marginTop:18},subtitle:{color:gold,fontSize:10,letterSpacing:3,marginTop:5},status:{fontWeight:'900',fontSize:16,marginTop:28},message:{color:gold,textAlign:'center',marginTop:10,lineHeight:20},audio:{backgroundColor:'#211637',borderWidth:1,borderColor:'#4b3569',borderRadius:18,padding:18,marginTop:28,width:'100%'},audioTitle:{color:'#fff',fontWeight:'900',fontSize:16},audioText:{color:muted,fontSize:12,lineHeight:18,marginTop:8},button:{padding:15,borderRadius:12,marginTop:20,alignItems:'center'},buttonText:{fontWeight:'900'},leave:{backgroundColor:'#34244d',padding:15,borderRadius:12,marginTop:18,width:'100%',alignItems:'center'},leaveText:{color:'#fff',fontWeight:'900'}});
