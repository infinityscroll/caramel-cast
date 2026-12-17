
                re[k] = a;
                im[k] = b;
            }
            // Pack the real inverse into a half-length complex transform.
            // Frequency bins k and mid-k share their even/odd decomposition.
            fr[0] = re[0] + re[mid];
            fi[0] = re[0] - re[mid];
            for (k = 1; k <= mid / 2; k++) {
                t = mid - k;
                v = bitrev[k] >> 1; z = bitrev[t] >> 1;
                xr = re[k] + re[t]; xi = im[k] - im[t];
                cr = re[k] - re[t]; ci = im[k] + im[t];
                a = cr * cos[k] - ci * sin[k];
                b = cr * sin[k] + ci * cos[k];
                fr[v] = xr - b; fi[v] = xi + a;
                fr[z] = xr + b; fi[z] = a - xi;
            }
            transform(fi,fr,mid,2);
            for (k = Math.max(0,-pos)/2; k < mid && pos+2*k<length; k++){
                audio[pos+2*k] += fr[k]*win[2*k]/(1.5*n);
                audio[pos+2*k+1] += fi[k]*win[2*k+1]/(1.5*n);
            }
