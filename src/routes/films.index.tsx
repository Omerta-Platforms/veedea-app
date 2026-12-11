import { createFileRoute } from '@tanstack/react-router';
import { useState } from 'react';
import { PageShell } from '@/components/site';
import { FilmCollection } from '@/components/film-collection';
import { fetchFilms } from '@/lib/content';
import { Input } from '@/components/ui/input';
export const Route=createFileRoute('/films/')({loader:()=>fetchFilms().catch((e)=>{console.error(e);return []}),head:()=>({meta:[{title:'Our Films — Veedea'},{name:'description',content:'Browse the Veedea film collection. Discover thrillers, crime stories and heartfelt dramas, and find your next screening.'},{property:'og:title',content:'Our Films — Veedea'},{property:'og:description',content:'Find your next story in the Veedea film collection.'},{property:'og:type',content:'website'},{name:'twitter:card',content:'summary_large_image'}]}),component:Films});
function Films(){const films=Route.useLoaderData();const [search,setSearch]=useState('');return <PageShell active="Our Films"><div className="page-heading"><div className="eyebrow red">THE VEEDEA COLLECTION</div><h1>Find your next story.</h1><p>Bold perspectives. Unforgettable characters. Explore our collection of original films.</p></div><section className="section"><Input className="max-w-sm mb-6" placeholder="Search films or genres…" aria-label="Search films" value={search} onChange={e=>setSearch(e.target.value)}/><FilmCollection films={films} search={search}/></section></PageShell>}
