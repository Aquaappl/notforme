#include <windows.h>
#include <stdio.h>
#include <stdint.h>
#include <math.h>
#include <emmintrin.h>
static HANDLE out;static void put(const char*n,uint32_t v){char b[100];DWORD w;int l=sprintf(b,"%s %08x\n",n,v);WriteFile(out,b,l,&w,0);}
#define N 60000
#define MIX(h,v) h=(h^(uint32_t)(v))*16777619u
#define ASM(name,code,...) static uint32_t __attribute__((noinline)) name(void){uint32_t h=2166136261u,x=1;for(int i=0;i<N;i++){x=x*1664525u+1013904223u;uint32_t a=x,b=(x>>7)^(x<<13),r=0,f=0;asm volatile(code __VA_ARGS__);MIX(h,r);MIX(h,f);}return h;}
#define RF : "=&r"(r),"=&r"(f):"r"(a),"r"(b):"cc","ecx","edx","eax"
#define FL "pushfl\n pop %1\n and $0x8c1,%1\n"
ASM(op_add,"mov %2,%0\n add %3,%0\n" FL,RF)
ASM(op_adc,"mov %2,%0\n add %3,%0\n adc %3,%0\n" FL,RF)
ASM(op_sub,"mov %2,%0\n sub %3,%0\n" FL,RF)
ASM(op_sbb,"mov %2,%0\n sub %3,%0\n sbb %2,%0\n" FL,RF)
ASM(op_cmpcc,"xor %0,%0\n cmp %3,%2\n setl %%cl\n setg %%ch\n setb %%dl\n seta %%dh\n movzwl %%cx,%0\n shl $16,%0\n movw %%dx,%w0\n" FL,RF)
ASM(op_cmp16,"xor %0,%0\n cmpw %w3,%w2\n setl %%cl\n setg %%ch\n setb %%dl\n setno %%dh\n movzwl %%cx,%0\n shl $16,%0\n movw %%dx,%w0\n" FL,RF)
ASM(op_cmp8,"mov %2,%%eax\n mov %3,%%edx\n xor %0,%0\n cmp %%dl,%%al\n setl %%cl\n setg %%ch\n setbe %%dl\n setns %%dh\n movzwl %%cx,%0\n shl $16,%0\n movw %%dx,%w0\n xor %1,%1\n",RF)
ASM(op_cmov,"mov %2,%0\n cmp %3,%2\n cmovl %3,%0\n mov %3,%1\n cmp %2,%3\n cmovb %2,%1\n",RF)
ASM(op_shl,"mov %3,%%ecx\n mov %2,%0\n shl %%cl,%0\n xor %1,%1\n",RF)
ASM(op_shr,"mov %3,%%ecx\n mov %2,%0\n shr %%cl,%0\n xor %1,%1\n",RF)
ASM(op_sar,"mov %3,%%ecx\n mov %2,%0\n sar %%cl,%0\n xor %1,%1\n",RF)
ASM(op_sar16,"mov %3,%%ecx\n mov %2,%0\n sarw $3,%w0\n shrw $2,%w0\n rolw $5,%w0\n xor %1,%1\n",RF)
ASM(op_rol,"mov %3,%%ecx\n mov %2,%0\n rol %%cl,%0\n ror $7,%0\n xor %1,%1\n",RF)
ASM(op_rcl,"mov %2,%0\n add %3,%0\n rcl $1,%0\n rcr $1,%0\n rcl $3,%0\n xor %1,%1\n",RF)
ASM(op_shld,"mov %3,%%ecx\n mov %2,%0\n shld %%cl,%3,%0\n mov %2,%1\n shrd $5,%3,%1\n",RF)
ASM(op_imul,"mov %2,%%eax\n imull %3\n mov %%eax,%0\n mov %%edx,%1\n",RF)
ASM(op_mul,"mov %2,%%eax\n mull %3\n mov %%eax,%0\n mov %%edx,%1\n",RF)
ASM(op_imul2,"mov %2,%0\n imul %3,%0\n mov %2,%1\n imulw $77,%w1,%w1\n",RF)
ASM(op_div,"mov %2,%%eax\n xor %%edx,%%edx\n mov %3,%%ecx\n or $1,%%ecx\n divl %%ecx\n mov %%eax,%0\n mov %%edx,%1\n",RF)
ASM(op_idiv,"mov %2,%%eax\n cltd\n mov %3,%%ecx\n sar $3,%%ecx\n or $1,%%ecx\n idivl %%ecx\n mov %%eax,%0\n mov %%edx,%1\n",RF)
ASM(op_neg,"mov %2,%0\n neg %0\n not %0\n bswap %0\n" FL,RF)
ASM(op_movsx,"mov %2,%%eax\n movsbl %%ah,%0\n movswl %%ax,%1\n movzbl %%al,%%edx\n add %%edx,%0\n",RF)
ASM(op_bit,"mov %3,%%ecx\n and $31,%%ecx\n mov %2,%0\n btc %%ecx,%0\n bts $3,%0\n btr $9,%0\n bsf %2,%1\n bsr %3,%%edx\n add %%edx,%1\n",RF)
ASM(op_xadd,"mov %2,%0\n mov %3,%1\n xadd %1,%0\n xchg %0,%1\n" ,RF)
ASM(op_inc,"mov %2,%0\n add %3,%0\n inc %0\n adc $0,%0\n dec %0\n sbb $0,%0\n" FL,RF)
ASM(op_lahf,"mov %2,%0\n sub %3,%0\n lahf\n movzbl %%ah,%1\n and $0xc5,%1\n",RF)
static uint32_t __attribute__((noinline)) op_x87(void){uint32_t h=1;x: ;double s=0.5;for(int i=1;i<N;i++){s=s*1.0000371+(double)i/3.0;if(s>1e6)s-=1e6;int v;double t=s*17.3-400000.0;asm volatile("fldl %1\n fistpl %0":"=m"(v):"m"(t));MIX(h,v);int64_t q;asm volatile("fldl %1\n fistpll %0":"=m"(q):"m"(t));MIX(h,q);MIX(h,q>>32);}return h;}
static uint32_t __attribute__((noinline)) op_x87cmp(void){uint32_t h=1;for(int i=1;i<N;i++){double a=(i*7919%1000)-500.0,b=(i*104729%1000)-500.0;unsigned short w;asm volatile("fldl %2\n fldl %1\n fucompp\n fnstsw %0":"=a"(w):"m"(a),"m"(b));MIX(h,w&0x4500);uint32_t f;asm volatile("fldl %2\n fldl %1\n fcomip %%st(1),%%st\n fstp %%st(0)\n pushfl\n pop %0":"=r"(f):"m"(a),"m"(b):"cc");MIX(h,f&0x45);}return h;}
static uint32_t __attribute__((noinline)) op_x87int(void){uint32_t h=1;for(int i=1;i<N;i++){int a=i*7919-20000000,b=(i%911)-455;if(!b)b=1;int r;asm volatile("fildl %1\n fildl %2\n fdivrp\n frndint\n fistpl %0":"=m"(r):"m"(a),"m"(b));MIX(h,r);short s=(short)a,t;asm volatile("filds %1\n fchs\n fabs\n fsqrt\n fistps %0":"=m"(t):"m"(s));MIX(h,t);}return h;}
static uint32_t __attribute__((noinline)) op_sse(void){uint32_t h=1;for(int i=1;i<N;i++){double a=(i*7919%100003)*1.37-60000,b=(i*104729%100003)*0.77-40000,r=a;int v,u;uint32_t f;asm volatile("minsd %1,%0":"+x"(r):"x"(b));asm volatile("cvttsd2si %1,%0":"=r"(v):"x"(r));asm volatile("cvtsd2si %1,%0":"=r"(u):"x"(a));asm volatile("ucomisd %2,%1\n pushfl\n pop %0":"=r"(f):"x"(a),"x"(b):"cc");MIX(h,v);MIX(h,u);MIX(h,f&0x45);float g=(float)a;asm volatile("cvttss2si %1,%0":"=r"(v):"x"(g));MIX(h,v);}return h;}
static uint32_t __attribute__((noinline)) op_sse2i(void){uint32_t h=1,x=5;__m128i s=_mm_set1_epi32(12345);for(int i=0;i<N;i++){x=x*1664525u+1013904223u;__m128i a=_mm_set_epi32(x,x^i,~x,x*3),b=_mm_set_epi32(i,x>>3,x<<5,7);s=_mm_xor_si128(s,_mm_add_epi32(a,_mm_unpacklo_epi8(b,a)));s=_mm_sub_epi16(s,_mm_mullo_epi16(a,b));s=_mm_packus_epi16(s,_mm_shuffle_epi32(a,0x1b));s=_mm_adds_epu8(s,_mm_min_epu8(a,b));s=_mm_or_si128(_mm_slli_epi32(s,3),_mm_srli_epi32(s,29));s=_mm_xor_si128(s,_mm_cmpgt_epi32(a,b));s=_mm_add_epi64(s,_mm_mul_epu32(a,b));MIX(h,_mm_cvtsi128_si32(s));MIX(h,_mm_movemask_epi8(s));}return h;}
static uint32_t __attribute__((noinline)) op_str(void){static unsigned char a[512],b[512];uint32_t h=1;for(int i=0;i<4000;i++){for(int k=0;k<64;k++)a[(i*13+k)&511]=(unsigned char)(i*k+k);void*d=b,*s=a;int c=100+(i&27);asm volatile("cld\n rep movsb":"+D"(d),"+S"(s),"+c"(c)::"memory");d=b+3;c=20+(i&7);asm volatile("rep stosl":"+D"(d),"+c"(c):"a"(i):"memory");d=b;s=a;c=128;asm volatile("repe cmpsb":"+D"(d),"+S"(s),"+c"(c)::"memory","cc");MIX(h,c);d=a;c=512;asm volatile("repne scasb":"+D"(d),"+c"(c):"a"(i&255):"cc");MIX(h,c);for(int k=0;k<128;k+=4)MIX(h,*(uint32_t*)(b+k));}return h;}
static int __attribute__((noinline)) rec(int n,int a,int b){if(n<=0)return a-b;return rec(n-1,b,a+n)+rec(n-2,a^n,b);}
static uint32_t __attribute__((noinline)) op_call(void){uint32_t h=1;for(int i=0;i<40;i++)MIX(h,rec(14,i,i*3));return h;}
static int f0(int a){return a+1;}static int f1(int a){return a*3;}static int f2(int a){return a^0x55;}static int f3(int a){return a>>1;}
static uint32_t __attribute__((noinline)) op_icall(void){int(*volatile t[4])(int)={f0,f1,f2,f3};uint32_t h=1;int v=9;for(int i=0;i<N;i++){v=t[(i*7+v)&3](v);switch(v&7){case 0:v+=5;break;case 1:v-=9;break;case 2:v^=i;break;case 3:v*=5;break;case 4:v=-v;break;case 5:v+=i;break;case 6:v|=1;break;default:v&=0xffff;}MIX(h,v);}return h;}
static uint32_t __attribute__((noinline)) op_rect(void){uint32_t h=1;for(int i=0;i<N;i++){RECT a={(i*37)%800-100,(i*53)%600-100,(i*91)%900,(i*71)%700},b={(i*17)%700-50,(i*29)%500-50,(i*43)%800,(i*61)%600},r;BOOL k=IntersectRect(&r,&a,&b);MIX(h,k);MIX(h,r.left);MIX(h,r.top);MIX(h,r.right);MIX(h,r.bottom);if(i%50==0){HRGN x=CreateRectRgnIndirect(&a),y=CreateRectRgnIndirect(&b),z=CreateRectRgn(0,0,0,0);MIX(h,CombineRgn(z,x,y,(i/50)%5+1));RECT c;MIX(h,GetRgnBox(z,&c));MIX(h,c.left^c.right^c.top^c.bottom);DeleteObject(x);DeleteObject(y);DeleteObject(z);}}return h;}
int WINAPI WinMain(HINSTANCE i,HINSTANCE p,LPSTR c,int s){out=CreateFileA("D:\\ops.txt",GENERIC_WRITE,FILE_SHARE_READ,0,CREATE_ALWAYS,0,0);
#define R(n) put(#n,n());
R(op_add)R(op_adc)R(op_sub)R(op_sbb)R(op_cmpcc)R(op_cmp16)R(op_cmp8)R(op_cmov)R(op_shl)R(op_shr)R(op_sar)R(op_sar16)R(op_rol)R(op_rcl)R(op_shld)R(op_imul)R(op_mul)R(op_imul2)R(op_div)R(op_idiv)R(op_neg)R(op_movsx)R(op_bit)R(op_xadd)R(op_inc)R(op_lahf)R(op_x87)R(op_x87cmp)R(op_x87int)R(op_sse)R(op_sse2i)R(op_str)R(op_call)R(op_icall)R(op_rect)
put("done",0);CloseHandle(out);return 0;}
