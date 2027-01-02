import React from 'react';
import { View, Text, TouchableOpacity, ScrollView, StyleSheet, StatusBar, Alert } from 'react-native';
import { router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';

const C = { bg:'#090610', panel:'#171020', gold:'#F3C95E', white:'#FFF9FF', muted:'#B8AFC1', purple:'#8E36D6', line:'#3E2854' };

type Tile = { name:string; icon:keyof typeof Ionicons.glyphMap; color:string; note?:string };
const lucky:Tile[] = [
 {name:'Lucky77 Pro',icon:'sparkles',color:'#6B1B32'}, {name:'GreedyBaby',icon:'happy',color:'#6A2B51'},
 {name:'LuckyFruit',icon:'nutrition',color:'#8A3A1D'}, {name:'GiftWheel',icon:'sync-circle',color:'#6B3D16'},
 {name:'Royal Quiz',icon:'school',color:'#59418C',note:'SERVER SCORED'},
 {name:'Greedy Star',icon:'star',color:'#53317E'}, {name:'Lucky Crash',icon:'flash',color:'#873026'},
 {name:'Lucky777',icon:'trophy',color:'#6B252C'}, {name:'CrashRocket',icon:'rocket',color:'#214D70'},
 {name:'Super Gems',icon:'diamond',color:'#237247'}, {name:'Original 777',icon:'albums',color:'#672E69'},
 {name:'MegaJackpot',icon:'gift',color:'#8A3C28'}, {name:'DragonVSTiger',icon:'flame',color:'#8B2B18'}
];
const party:Tile[] = [
 {name:'Lucky Bag',icon:'gift',color:'#A52C24'}, {name:'Video/Music',icon:'videocam',color:'#622A8B'},
 {name:'PK',icon:'people',color:'#1E5B9A'}, {name:'Super Winner',icon:'disc',color:'#7540A1'}
];
const tools:Tile[] = [
 {name:'Music',icon:'musical-notes',color:'#2A6C86'}, {name:'Store',icon:'storefront',color:'#98713B'},
 {name:'Effect',icon:'color-wand',color:'#5844A0'}, {name:'My Items',icon:'shirt',color:'#7745A1'},
 {name:'Clean Chat',icon:'brush',color:'#3D805B'}
];

function GameTile({item}:{item:Tile}) {
 const playable = item.name === 'LuckyFruit' || item.name === 'GiftWheel' || item.name === 'Royal Quiz';
 const slug = item.name === 'LuckyFruit' ? 'luckyfruit' : item.name === 'GiftWheel' ? 'giftwheel' : 'royalquiz';
 return <TouchableOpacity activeOpacity={0.85} style={s.tile} onPress={()=>playable ? router.push(('/game/'+slug) as any) : Alert.alert(item.name,'This game is in the catalogue. Its dedicated game server and rules are not connected yet.')}>
  <View style={[s.art,{backgroundColor:item.color}]}><Ionicons name={item.icon} size={30} color="#FFF0B6"/></View>
  <Text numberOfLines={2} style={s.tileName}>{item.name}</Text>
 </TouchableOpacity>;
}
function Section({title,items}:{title:string;items:Tile[]}) {
 return <View style={s.section}><View style={s.sectionHead}><Text style={s.sectionTitle}>{title}</Text><Text style={s.count}>{items.length} ITEMS</Text></View><View style={s.grid}>{items.map(item=><GameTile key={item.name} item={item}/>)}</View></View>;
}
export default function Games() {
 return <View style={s.root}><StatusBar barStyle="light-content" backgroundColor={C.bg}/><ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={s.content}>
  <TouchableOpacity onPress={()=>router.back()} style={s.back}><Ionicons name="chevron-back" size={19} color={C.gold}/><Text style={s.backText}>BACK</Text></TouchableOpacity>
  <View style={s.hero}><View style={s.heroIcon}><Ionicons name="game-controller" size={29} color={C.gold}/></View><View style={{flex:1}}><Text style={s.brand}>VOICE KING <Text style={{color:C.gold}}>GAMES</Text></Text><Text style={s.subtitle}>PLAY • CONNECT • ENJOY</Text></View><Ionicons name="sparkles" size={25} color={C.gold}/></View>
  <View style={s.notice}><Ionicons name="information-circle" size={17} color={C.gold}/><Text style={s.noticeText}>Royal Quiz is a server-verified skill game that awards weekly ranking points. Lucky Fruit and Gift Wheel are free practice-only. Other catalogue titles are not playable yet.</Text></View>
  <Section title="LUCKY GAMES" items={lucky}/>
  <Section title="PARTY GAME" items={party}/>
  <Section title="TOOLS" items={tools}/>
  <Text style={s.footer}>VOICE KING • ROYAL GAME ZONE</Text>
 </ScrollView></View>;
}
const s=StyleSheet.create({
 root:{flex:1,backgroundColor:C.bg},content:{paddingHorizontal:15,paddingTop:15,paddingBottom:36},
 back:{flexDirection:'row',alignItems:'center',alignSelf:'flex-start',marginTop:22,marginBottom:14},backText:{color:C.gold,fontSize:10,fontWeight:'900',letterSpacing:1},
 hero:{flexDirection:'row',alignItems:'center',gap:11,padding:14,borderRadius:18,backgroundColor:'#1D102B',borderWidth:1,borderColor:'#75419B',marginBottom:12},
 heroIcon:{width:48,height:48,borderRadius:15,backgroundColor:'#39204F',alignItems:'center',justifyContent:'center'},brand:{color:C.white,fontSize:17,fontWeight:'900',letterSpacing:1},subtitle:{color:C.gold,fontSize:8,fontWeight:'800',letterSpacing:1.5,marginTop:4},
 notice:{flexDirection:'row',alignItems:'flex-start',gap:8,padding:11,borderRadius:12,backgroundColor:'#20172A',borderWidth:1,borderColor:'#58402C',marginBottom:18},noticeText:{color:'#D8CCDF',fontSize:9,lineHeight:14,flex:1},
 section:{marginBottom:19},sectionHead:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',marginBottom:11},sectionTitle:{color:C.white,fontSize:15,fontWeight:'900'},count:{color:C.gold,fontSize:8,fontWeight:'900',letterSpacing:1},
 grid:{flexDirection:'row',flexWrap:'wrap',justifyContent:'flex-start',rowGap:14},tile:{width:'25%',alignItems:'center',paddingHorizontal:3},art:{width:62,height:62,borderRadius:17,alignItems:'center',justifyContent:'center',borderWidth:1,borderColor:'#FFFFFF30'},tileName:{color:'#E9E1EE',fontSize:9,textAlign:'center',marginTop:7,minHeight:25,fontWeight:'700'},
 footer:{color:'#776A83',fontSize:8,textAlign:'center',letterSpacing:1.5,marginTop:8}
});