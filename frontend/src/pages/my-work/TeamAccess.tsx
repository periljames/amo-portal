import {useState} from "react";
import {useQuery} from "@tanstack/react-query";
import {useParams} from "react-router-dom";
import {apiGet} from "../../services/crs";
import {getCachedUser} from "../../services/auth";
import UserAccessPanel from "../admin-users/UserAccessPanel";
export default function TeamAccess(){
 const actor=getCachedUser(),{amoCode=""}=useParams();const [search,setSearch]=useState(""),[person,setPerson]=useState("");
 const people=useQuery({queryKey:["permission-recipients",actor?.amo_id,actor?.id,search],queryFn:()=>apiGet<Array<{id:string;name:string}>>(`/workforce/permission-recipients?search=${encodeURIComponent(search)}`),retry:false});
 return <><p>Delegate department permissions you hold. An admin must first authorise you to manage team access.</p>{people.error?<p role="alert">{(people.error as Error).message}</p>:<><div className="staff-work__form"><label>Find employee<input value={search} onChange={e=>setSearch(e.target.value)}/></label><label>Employee<select value={person} onChange={e=>setPerson(e.target.value)}><option value="">Select employee</option>{people.data?.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label></div>{person&&<UserAccessPanel key={person} userId={person} amoCode={amoCode} roleControls={false}/>}</>}</>;
}
